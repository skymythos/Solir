package clef

import (
	"bufio"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const testWSGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

func hijackTestWS(w http.ResponseWriter, r *http.Request) (net.Conn, *bufio.ReadWriter, bool) {
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		return nil, nil, false
	}
	conn, rw, err := hijacker.Hijack()
	if err != nil {
		return nil, nil, false
	}
	key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
	sum := sha1.Sum([]byte(key + testWSGUID))
	accept := base64.StdEncoding.EncodeToString(sum[:])
	reply := "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := io.WriteString(conn, reply); err != nil {
		_ = conn.Close()
		return nil, nil, false
	}
	return conn, rw, true
}

func writeTestWSJSON(mu *sync.Mutex, conn net.Conn, v any) {
	payload, _ := json.Marshal(v)
	var hdr [10]byte
	hdr[0] = 0x81
	n := len(payload)
	idx := 2
	if n < 126 {
		hdr[1] = byte(n)
	} else {
		if n > 65535 {
			return
		}
		hdr[1] = 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
		idx = 4
	}
	frame := make([]byte, idx+n)
	copy(frame[:idx], hdr[:idx])
	copy(frame[idx:], payload)
	mu.Lock()
	_, _ = conn.Write(frame)
	mu.Unlock()
}

func readTestWSFrame(br *bufio.Reader) ([]byte, error) {
	for {
		var hdr [2]byte
		if _, err := io.ReadFull(br, hdr[:]); err != nil {
			return nil, err
		}
		opcode := hdr[0] & 0x0F
		masked := (hdr[1] & 0x80) != 0
		length := int(hdr[1] & 0x7F)
		switch length {
		case 126:
			var ext [2]byte
			if _, err := io.ReadFull(br, ext[:]); err != nil {
				return nil, err
			}
			length = int(binary.BigEndian.Uint16(ext[:]))
		case 127:
			var ext [8]byte
			if _, err := io.ReadFull(br, ext[:]); err != nil {
				return nil, err
			}
			u64 := binary.BigEndian.Uint64(ext[:])
			if u64 > 1<<20 {
				return nil, errors.New("frame too large")
			}
			length = int(u64)
		}
		var mask [4]byte
		if masked {
			if _, err := io.ReadFull(br, mask[:]); err != nil {
				return nil, err
			}
		}
		buf := make([]byte, length)
		if length > 0 {
			if _, err := io.ReadFull(br, buf); err != nil {
				return nil, err
			}
		}
		if masked {
			for i := range buf {
				buf[i] ^= mask[i%4]
			}
		}
		if opcode == 0x8 {
			return nil, io.EOF
		}
		if opcode == 0x1 || opcode == 0x2 {
			return buf, nil
		}
	}
}

func TestConnectorPairingRemoteCatalogAndRemoteChatIsolation(t *testing.T) {
	solirHome := t.TempDir()
	userHome := filepath.Join(t.TempDir(), "user")
	if err := os.MkdirAll(userHome, 0o700); err != nil {
		t.Fatal(err)
	}

	var persistedSecretsMu sync.Mutex
	persistedSecrets := map[string]string{}
	localToolInvoked := false

	const deviceSecret = "tok-cloud-secret-999"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/skybot/local-connector/device/exchange" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"deviceId":"dev-solir","token":"`+deviceSecret+`","tunnelPath":"/connector/v1/tunnel"}`)
			return
		}
		if r.URL.Path != "/connector/v1/tunnel" || r.Header.Get("Authorization") != "Bearer "+deviceSecret {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		conn, rw, ok := hijackTestWS(w, r)
		if !ok {
			return
		}
		defer func() { _ = conn.Close() }()
		var writeMu sync.Mutex
		for {
			raw, err := readTestWSFrame(rw.Reader)
			if err != nil {
				return
			}
			var f connector.Frame
			if json.Unmarshal(raw, &f) != nil || f.Type != "device_rpc_request" {
				continue
			}
			switch f.Method {
			case "remote.status":
				writeTestWSJSON(&writeMu, conn, connector.Frame{
					Type:   "device_rpc_response",
					ID:     f.ID,
					Result: json.RawMessage(`{"workspaceId":"ws-remote","displayName":"Bob","status":{"state":"online","revision":1}}`),
				})
			case "remote.projects.list":
				writeTestWSJSON(&writeMu, conn, connector.Frame{
					Type:   "device_rpc_response",
					ID:     f.ID,
					Result: json.RawMessage(`{"workspaceId":"ws-remote","items":[{"id":"proj-r1","name":"Cloud Repo","mainConversationId":"conv-r-main"}]}`),
				})
			case "remote.chat.list":
				writeTestWSJSON(&writeMu, conn, connector.Frame{
					Type:   "device_rpc_response",
					ID:     f.ID,
					Result: json.RawMessage(`{"workspaceId":"ws-remote","hasMore":false,"items":[{"id":"conv-r1","workspaceId":"ws-remote","title":"Cloud Support","lastTurnStatus":"succeeded"}]}`),
				})
			case "remote.chat.send":
				writeTestWSJSON(&writeMu, conn, connector.Frame{
					Type:   "device_rpc_response",
					ID:     f.ID,
					Result: json.RawMessage(`{"conversation":{"id":"conv-r-new","workspaceId":"ws-remote","title":"Hello Cloud"}}`),
				})
			case "remote.events.subscribe":
				writeTestWSJSON(&writeMu, conn, connector.Frame{
					Type:   "device_rpc_response",
					ID:     f.ID,
					Result: json.RawMessage(`{"subscriptionId":"sub-r1","backlog":[{"conversationId":"conv-r-new","workspaceId":"ws-remote","cursor":1,"turnId":"t-1","type":"turn.succeeded"}]}`),
				})
			case "remote.chat.get":
				writeTestWSJSON(&writeMu, conn, connector.Frame{
					Type:   "device_rpc_response",
					ID:     f.ID,
					Result: json.RawMessage(`{"conversation":{"id":"conv-r-new","workspaceId":"ws-remote"},"messages":[{"id":"m1","role":"user","content":"ping cloud"},{"id":"m2","role":"assistant","content":"pong from brain"}]}`),
				})
			case "device.unpair":
				writeTestWSJSON(&writeMu, conn, connector.Frame{
					Type:   "device_rpc_response",
					ID:     f.ID,
					Result: json.RawMessage(`{"unpaired":true}`),
				})
			}
		}
	}))
	defer srv.Close()

	authMgr, _ := auth.Open(solirHome)
	trust, _ := auth.OpenTrustAuthority(solirHome)
	sessStore, _ := sessionlog.Open(solirHome)
	policy, _ := sandbox.OpenPolicyStore(solirHome, userHome)
	toolMgr, _ := tools.OpenManager(solirHome, userHome, policy)
	eb := bus.NewEventBus(128)

	gw, err := NewGateway(GatewayConfig{
		SolirHome:           solirHome,
		UserHome:            userHome,
		Auth:                authMgr,
		Trust:               trust,
		Bus:                 eb,
		Sessions:            sessStore,
		Policy:              policy,
		Tools:               toolMgr,
		ConnectorHTTPClient: srv.Client(),
		PersistHostSecrets: func(setMap map[string]string, deleteKeys []string) {
			persistedSecretsMu.Lock()
			maps.Copy(persistedSecrets, setMap)
			for _, k := range deleteKeys {
				delete(persistedSecrets, k)
			}
			persistedSecretsMu.Unlock()
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()
	gw.toolExecHook = func(_ context.Context, _, _, _, _ string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		localToolInvoked = true
		return parsedCLIOutput{Text: "local"}, nil
	}

	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, PeerContext{
			Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
			Transport: "unix-socket",
		})
	}()
	defer func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-serveDone
	}()

	client := startTestSyncClient(t, clientPipe)
	defer client.close()

	pairRes := client.callRPC("pair-1", clefpb.ClefOp_CLEF_OP_CONNECTOR_PAIR_EXCHANGE, &clefpb.ConnectorPairExchangeRequest{
		EndpointUrl: srv.URL,
		Label:       "Cloud Staging",
		PairingCode: "lc-pair-1",
	})
	if !pairRes.GetOk() {
		t.Fatalf("pair RPC failed: %+v", pairRes.GetError())
	}
	var pairSnap clefpb.ConnectorSnapshot
	if err := proto.Unmarshal(pairRes.GetPayload(), &pairSnap); err != nil {
		t.Fatal(err)
	}
	if pairSnap.GetActiveClusterId() == "" || len(pairSnap.GetProfiles()) != 1 {
		t.Fatalf("unexpected pair snapshot: %+v", &pairSnap)
	}
	persistedSecretsMu.Lock()
	storedTok := persistedSecrets[connector.ClusterSecretKey(pairSnap.GetActiveClusterId())]
	persistedSecretsMu.Unlock()
	if storedTok != deviceSecret {
		t.Fatalf("expected keychain callback to receive credential, got %q", storedTok)
	}

	stateBytes, err := os.ReadFile(filepath.Join(solirHome, "meta", "gateway_state.json"))
	if err == nil && strings.Contains(string(stateBytes), deviceSecret) {
		t.Fatal("raw connector credential leaked to gateway_state.json")
	}

	var refreshResp clefpb.ConnectorRefreshRemoteResponse
	deadline := time.Now().Add(5 * time.Second)
	for {
		res := client.callRPC("refresh", clefpb.ClefOp_CLEF_OP_CONNECTOR_REMOTE_REFRESH, &clefpb.ConnectorRefreshRemoteRequest{
			ClusterId: pairSnap.GetActiveClusterId(),
			Page:      1,
			Size:      20,
		})
		if res.GetOk() {
			if err := proto.Unmarshal(res.GetPayload(), &refreshResp); err != nil {
				t.Fatal(err)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("tunnel did not come online before deadline: %+v", res.GetError())
		}
		timer := time.NewTimer(25 * time.Millisecond)
		<-timer.C
		timer.Stop()
	}
	if refreshResp.GetRemoteSessionCount() != 1 || refreshResp.GetRemoteProjectCount() != 1 {
		t.Fatalf("unexpected remote refresh counts: %+v", &refreshResp)
	}

	createRes := client.callRPC("create-1", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:        "Cloud Draft",
		ExecutionEnv: clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE,
		ClusterId:    pairSnap.GetActiveClusterId(),
	})
	if !createRes.GetOk() {
		t.Fatalf("create remote session failed: %+v", createRes.GetError())
	}
	var remoteSess clefpb.Session
	if err := proto.Unmarshal(createRes.GetPayload(), &remoteSess); err != nil {
		t.Fatal(err)
	}
	if remoteSess.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		t.Fatalf("expected remote execution env, got %+v", &remoteSess)
	}

	sendRes := client.callRPC("send-1", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: remoteSess.GetId(),
		Prompt:    "ping cloud",
	})
	if !sendRes.GetOk() {
		t.Fatalf("send remote prompt failed: %+v", sendRes.GetError())
	}
	var sendResp clefpb.SendPromptResponse
	if err := proto.Unmarshal(sendRes.GetPayload(), &sendResp); err != nil {
		t.Fatal(err)
	}
	if sendResp.GetRunId() == "" {
		t.Fatal("expected run id for remote send")
	}

	doneDelta := client.waitDelta(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, 5*time.Second)
	var turnEv clefpb.TurnEvent
	if err := proto.Unmarshal(doneDelta.GetPayload(), &turnEv); err != nil {
		t.Fatal(err)
	}
	if turnEv.GetSessionId() != remoteSess.GetId() || turnEv.GetError() != "" {
		t.Fatalf("unexpected remote turn completion: %+v", &turnEv)
	}
	if localToolInvoked {
		t.Fatal("local CLI runner must never execute on remote session")
	}

	blocksRes := client.callRPC("blocks-1", clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: remoteSess.GetId(),
	})
	if !blocksRes.GetOk() {
		t.Fatalf("load remote blocks failed: %+v", blocksRes.GetError())
	}
	var blocksResp clefpb.LoadSessionBlocksResponse
	if err := proto.Unmarshal(blocksRes.GetPayload(), &blocksResp); err != nil {
		t.Fatal(err)
	}
	if len(blocksResp.GetBlocks()) != 2 || blocksResp.GetBlocks()[1].GetContent() != "pong from brain" {
		t.Fatalf("unexpected remote blocks: %+v", blocksResp.GetBlocks())
	}
}
