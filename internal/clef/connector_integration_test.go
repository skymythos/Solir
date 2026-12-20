package clef

import (
	"archive/zip"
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
	unsubscribed := make(chan string, 1)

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
			case "remote.events.unsubscribe", "remote.chat.delete":
				if f.Method == "remote.events.unsubscribe" {
					var params struct {
						SubscriptionID string `json:"subscriptionId"`
					}
					if err := json.Unmarshal(f.Params, &params); err != nil {
						t.Error(err)
					}
					unsubscribed <- params.SubscriptionID
				}
				writeTestWSJSON(&writeMu, conn, connector.Frame{Type: "device_rpc_response", ID: f.ID, Result: json.RawMessage(`{}`)})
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

	trust, _ := auth.OpenTrustAuthority(solirHome)
	sessStore, _ := sessionlog.Open(solirHome)
	policy, _ := sandbox.OpenPolicyStore(solirHome, userHome)
	toolMgr, _ := tools.OpenManager(solirHome, userHome, policy)
	eb := bus.NewEventBus(128)

	gw, err := NewGateway(GatewayConfig{
		SolirHome:           solirHome,
		UserHome:            userHome,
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
	gw.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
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

	deleted := client.callRPC("delete-remote", clefpb.ClefOp_CLEF_OP_SESSION_DELETE, &clefpb.DeleteSessionRequest{SessionId: remoteSess.GetId()})
	if !deleted.GetOk() {
		t.Fatalf("delete remote: %v", deleted.GetError())
	}
	select {
	case id := <-unsubscribed:
		if id != "sub-r1" {
			t.Fatalf("unexpected subscription: %q", id)
		}
	default:
		t.Fatal("remote subscription leaked")
	}
	gw.remoteMu.Lock()
	_, subscribed := gw.remoteSubs["conv-r-new"]
	_, mapped := gw.remoteConvBySession[remoteSess.GetId()]
	_, cursor := gw.remoteCursorByConv["conv-r-new"]
	gw.remoteMu.Unlock()
	if subscribed || mapped || cursor {
		t.Fatal("remote session state leaked")
	}
}

func TestIncompleteRemoteCatalogDoesNotPublishPartialResults(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	const valid = `{"workspaceId":"one","items":[{"id":"remote-only"}]}`
	for _, bad := range []string{`null`, `{}`, `{"items":"invalid"}`, `{"workspaceId":"two","items":[]}`, `{"items":[{"id":"item","workspaceId":"two"}]}`, `{"items":[{"id":"a"},{"id":"a"}]}`} {
		for _, pair := range [][2]string{{valid, bad}, {bad, valid}} {
			if _, err := g.applyRemoteCatalog("test", "one", json.RawMessage(pair[0]), json.RawMessage(pair[1]), 1, 20); err == nil {
				t.Fatalf("accepted incomplete catalog %v", pair)
			}
		}
	}
	for _, id := range []string{env.mainID, env.project.GetId()} {
		raw, err := json.Marshal(map[string]any{"items": []map[string]string{{"id": id}}})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = g.applyRemoteCatalog("test", "one", raw, raw, 1, 20); err == nil {
			t.Fatal("allowed remote replacement of local data")
		}
	}
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	if g.projectsMeta["remote-only"] != nil || g.sessionsMeta["remote-only"] != nil {
		t.Fatal("partial catalog leaked into local state")
	}
}

func seedMaterialsFixture(t *testing.T, userHome string) {
	t.Helper()
	claudeDir := filepath.Join(userHome, ".claude")
	if err := os.MkdirAll(claudeDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(claudeDir, "CLAUDE.md"), []byte("Keep responses concise."), 0o600); err != nil {
		t.Fatal(err)
	}
	mcpJSON := `{"mcpServers":{"linear":{"command":"npx","args":["-y","@linear/mcp"],"env":{"LINEAR_API_KEY":"lin_api_secret_123"}}}}`
	if err := os.WriteFile(filepath.Join(userHome, ".claude.json"), []byte(mcpJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	projDir := filepath.Join(claudeDir, "projects", "-tmp-demo")
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}
	sessLines := `{"type":"user","timestamp":"2026-10-01T10:00:00Z","cwd":"/tmp/demo","message":{"role":"user","content":"Hello Claude"}}` + "\n" +
		`{"type":"assistant","timestamp":"2026-10-01T10:00:05Z","message":{"role":"assistant","content":[{"type":"text","text":"Hi there"}]}}` + "\n"
	if err := os.WriteFile(filepath.Join(projDir, "sess-1.jsonl"), []byte(sessLines), 0o600); err != nil {
		t.Fatal(err)
	}
}

func startMaterialsTestServer(t *testing.T, deviceSecret string, pushedBody *[]byte) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/skybot/local-connector/device/exchange":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"deviceId":"dev-mat","token":"`+deviceSecret+`","tunnelPath":"/connector/v1/tunnel"}`)
		case "/api/v1/skybot/local-connector/device/import-staging":
			if r.Header.Get("Authorization") != "Bearer "+deviceSecret {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			body, _ := io.ReadAll(r.Body)
			*pushedBody = body
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, `{"data":{"stagingId":"stg-1","deviceName":"work-mac","itemCount":2,"createdAt":"2026-10-01T10:00:00Z","expiresAt":"2026-10-01T11:00:00Z"}}`)
		case "/connector/v1/tunnel":
			if r.Header.Get("Authorization") != "Bearer "+deviceSecret {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			conn, _, ok := hijackTestWS(w, r)
			if ok {
				defer func() { _ = conn.Close() }()
				var buf [1]byte
				_, _ = conn.Read(buf[:])
			}
		default:
			http.NotFound(w, r)
		}
	}))
}

func assertMaterialScanResults(t *testing.T, scanResp *clefpb.ConnectorMaterialsScanResponse) []string {
	t.Helper()
	if !scanResp.GetDiscoveryGranted() || len(scanResp.GetItems()) < 3 {
		t.Fatalf("expected discovery granted and >=3 items, got granted=%v len=%d", scanResp.GetDiscoveryGranted(), len(scanResp.GetItems()))
	}
	var selectedIDs []string
	var sawSession, sawMCP bool
	for _, item := range scanResp.GetItems() {
		if strings.Contains(item.GetPreview(), "lin_api_secret_123") {
			t.Fatalf("raw MCP secret leaked in preview: %s", item.GetPreview())
		}
		if item.GetKind() == "mcp" {
			sawMCP = true
		}
		if item.GetKind() == "session" {
			sawSession = true
			if item.GetSelectedByDefault() {
				t.Fatal("session materials must default unchecked")
			}
			continue
		}
		if item.GetSelectedByDefault() {
			selectedIDs = append(selectedIDs, item.GetId())
		}
	}
	if !sawMCP || !sawSession {
		t.Fatalf("expected mcp=%v and session=%v in scan response", sawMCP, sawSession)
	}
	return selectedIDs
}

func TestConnectorMaterialsScanPushExportAndBrowserMode(t *testing.T) {
	remotePeer := PeerContext{Transport: "iroh-p2p", DevicePubKeyHex: "abcdef01"}
	for _, op := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_SCAN,
		clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_PUSH,
		clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_EXPORT_ZIP,
		clefpb.ClefOp_CLEF_OP_CONNECTOR_SET_BROWSER_MODE,
	} {
		code, _, _, allowed := AuthorizeOp(remotePeer, op)
		if allowed || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("op %v must enforce TrustLocalHostOnly, got allowed=%v code=%v", op, allowed, code)
		}
	}

	solirHome := t.TempDir()
	userHome := filepath.Join(t.TempDir(), "user")
	if err := os.MkdirAll(userHome, 0o700); err != nil {
		t.Fatal(err)
	}
	seedMaterialsFixture(t, userHome)

	const deviceSecret = "tok-mat-secret"
	var pushedBody []byte
	srv := startMaterialsTestServer(t, deviceSecret, &pushedBody)
	defer srv.Close()

	trust, _ := auth.OpenTrustAuthority(solirHome)
	sessStore, _ := sessionlog.Open(solirHome)
	policy, _ := sandbox.OpenPolicyStore(solirHome, userHome)
	toolMgr, _ := tools.OpenManager(solirHome, userHome, policy)
	gw, err := NewGateway(GatewayConfig{
		SolirHome:           solirHome,
		UserHome:            userHome,
		Trust:               trust,
		Bus:                 bus.NewEventBus(64),
		Sessions:            sessStore,
		Policy:              policy,
		Tools:               toolMgr,
		ConnectorHTTPClient: srv.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()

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

	beforeRes := client.callRPC("scan-before", clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_SCAN, &clefpb.ConnectorMaterialsScanRequest{})
	if !beforeRes.GetOk() {
		t.Fatalf("scan before grant failed: %+v", beforeRes.GetError())
	}
	var beforeResp clefpb.ConnectorMaterialsScanResponse
	if err := proto.Unmarshal(beforeRes.GetPayload(), &beforeResp); err != nil {
		t.Fatal(err)
	}
	if beforeResp.GetDiscoveryGranted() || len(beforeResp.GetItems()) != 0 {
		t.Fatalf("expected zero items before discovery grant, got %+v", &beforeResp)
	}

	discRes := client.callRPC("disc-on", clefpb.ClefOp_CLEF_OP_SANDBOX_SET_DISCOVERY, &clefpb.SetDiscoveryAccessRequest{
		AllowPathScan: true,
	})
	if !discRes.GetOk() {
		t.Fatalf("enable discovery failed: %+v", discRes.GetError())
	}

	scanRes := client.callRPC("scan-after", clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_SCAN, &clefpb.ConnectorMaterialsScanRequest{
		IncludeSessions: true,
	})
	if !scanRes.GetOk() {
		t.Fatalf("scan after grant failed: %+v", scanRes.GetError())
	}
	var scanResp clefpb.ConnectorMaterialsScanResponse
	if err := proto.Unmarshal(scanRes.GetPayload(), &scanResp); err != nil {
		t.Fatal(err)
	}
	selectedIDs := assertMaterialScanResults(t, &scanResp)

	pairRes := client.callRPC("pair-mat", clefpb.ClefOp_CLEF_OP_CONNECTOR_PAIR_EXCHANGE, &clefpb.ConnectorPairExchangeRequest{
		EndpointUrl: srv.URL,
		Label:       "Materials Cluster",
		PairingCode: "lc-mat-1",
	})
	if !pairRes.GetOk() {
		t.Fatalf("pair RPC failed: %+v", pairRes.GetError())
	}
	var snap clefpb.ConnectorSnapshot
	if err := proto.Unmarshal(pairRes.GetPayload(), &snap); err != nil {
		t.Fatal(err)
	}

	pushRes := client.callRPC("push-mat", clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_PUSH, &clefpb.ConnectorMaterialsPushRequest{
		ClusterId:   snap.GetActiveClusterId(),
		SelectedIds: selectedIDs,
	})
	if !pushRes.GetOk() {
		t.Fatalf("push materials failed: %+v", pushRes.GetError())
	}
	var pushResp clefpb.ConnectorMaterialsPushResponse
	if err := proto.Unmarshal(pushRes.GetPayload(), &pushResp); err != nil {
		t.Fatal(err)
	}
	if pushResp.GetStagingId() != "stg-1" || !strings.Contains(pushResp.GetConfirmUrl(), "/my-ai/import?staged=latest") {
		t.Fatalf("unexpected push receipt: %+v", &pushResp)
	}
	if strings.Contains(string(pushedBody), "lin_api_secret_123") {
		t.Fatal("raw secret leaked into pushed staging payload")
	}

	exportPath := filepath.Join(solirHome, "export.zip")
	zipRes := client.callRPC("zip-mat", clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_EXPORT_ZIP, &clefpb.ConnectorMaterialsExportZipRequest{
		ClusterId:       snap.GetActiveClusterId(),
		SelectedIds:     selectedIDs,
		DestinationPath: exportPath,
	})
	if !zipRes.GetOk() {
		t.Fatalf("export zip failed: %+v", zipRes.GetError())
	}
	var zipResp clefpb.ConnectorMaterialsExportZipResponse
	if err := proto.Unmarshal(zipRes.GetPayload(), &zipResp); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.OpenReader(zipResp.GetFilePath())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = zr.Close() }()
	if len(zr.File) != 1 || zr.File[0].Name != "manifest.json" || zr.File[0].Method != zip.Store {
		t.Fatalf("unexpected zip entries: %+v", zr.File)
	}

	modeRes := client.callRPC("mode-attach", clefpb.ClefOp_CLEF_OP_CONNECTOR_SET_BROWSER_MODE, &clefpb.ConnectorSetBrowserModeRequest{
		ClusterId: snap.GetActiveClusterId(),
		Mode:      "attach",
	})
	if !modeRes.GetOk() {
		t.Fatalf("set browser mode failed: %+v", modeRes.GetError())
	}
	var modeSnap clefpb.ConnectorSnapshot
	if err := proto.Unmarshal(modeRes.GetPayload(), &modeSnap); err != nil {
		t.Fatal(err)
	}
	if len(modeSnap.GetProfiles()) != 1 || modeSnap.GetProfiles()[0].GetCapabilities().GetBrowserMode() != "attach" {
		t.Fatalf("expected browserMode attach in snapshot, got %+v", modeSnap.GetProfiles())
	}
}
