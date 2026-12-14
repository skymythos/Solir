package clef

import (
	"bufio"
	"context"
	"crypto/sha1"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/im"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const imTestWSGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

func newIMTestGateway(t *testing.T, solirHome, userHome string, dialCfg *im.WSDialConfig) *Gateway {
	t.Helper()
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome:      solirHome,
		UserHome:       userHome,
		Auth:           authMgr,
		Trust:          trust,
		Bus:            bus.NewEventBus(64),
		Sessions:       sessions,
		Policy:         policy,
		IMWSDialConfig: dialCfg,
	})
	if err != nil {
		t.Fatal(err)
	}
	return gw
}

func acceptIMClefTestWS(w http.ResponseWriter, r *http.Request) (net.Conn, *bufio.ReadWriter, bool) {
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "hijack unsupported", http.StatusInternalServerError)
		return nil, nil, false
	}
	conn, rw, err := hijacker.Hijack()
	if err != nil {
		return nil, nil, false
	}
	key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
	sum := sha1.Sum([]byte(key + imTestWSGUID))
	accept := base64.StdEncoding.EncodeToString(sum[:])
	reply := "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := io.WriteString(conn, reply); err != nil {
		_ = conn.Close()
		return nil, nil, false
	}
	return conn, rw, true
}

func writeIMClefTestWSFrame(conn net.Conn, payload []byte) error {
	var hdr [10]byte
	hdr[0] = 0x81
	n := len(payload)
	idx := 2
	switch {
	case n < 126:
		hdr[1] = byte(n)
	case n <= 65535:
		hdr[1] = 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
		idx = 4
	default:
		return errors.New("frame too large")
	}
	frame := make([]byte, idx+n)
	copy(frame[:idx], hdr[:idx])
	copy(frame[idx:], payload)
	_, err := conn.Write(frame)
	return err
}

func readIMClefTestWSFrame(br *bufio.Reader) ([]byte, error) {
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

func clefTestTLSConfig(srv *httptest.Server) *tls.Config {
	tr, ok := srv.Client().Transport.(*http.Transport)
	if !ok || tr.TLSClientConfig == nil {
		return &tls.Config{MinVersion: tls.VersionTLS12}
	}
	return tr.TLSClientConfig.Clone()
}

func TestIMChannelsCRUDPersistenceAndTrustPolicy(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	gw := newIMTestGateway(t, solirHome, userHome, nil)

	remotePeer := PeerContext{Transport: "iroh-p2p", DevicePubKeyHex: strings.Repeat("a", 64)}
	for _, op := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_IM_CHANNELS_LIST,
		clefpb.ClefOp_CLEF_OP_IM_CHANNEL_UPSERT,
		clefpb.ClefOp_CLEF_OP_IM_CHANNEL_TOGGLE,
		clefpb.ClefOp_CLEF_OP_IM_CHANNEL_DELETE,
	} {
		if code, _, _, allowed := AuthorizeOp(remotePeer, op); allowed || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected %s denied for remote peer, got allowed=%v code=%v", op.String(), allowed, code)
		}
	}

	busCh, unsub := gw.cfg.Bus.Subscribe()
	defer unsub()

	upsertMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_IM_CHANNEL_UPSERT, &clefpb.ImChannelUpsertRequest{
		Id:                      "feishu-ops",
		Provider:                "feishu",
		DisplayName:             "Feishu Operations",
		AppId:                   "cli_ops_1",
		DefaultChatId:           "oc_ops_1",
		DefaultProjectId:        "proj-ops",
		Locale:                  "zh-CN",
		Enabled:                 false,
		AllowNonRedlineApproval: true,
		CredentialKeyRef:        "im:feishu-ops",
	})
	if err != nil {
		t.Fatalf("upsert failed: %v", err)
	}
	entry := upsertMsg.(*clefpb.ImChannelEntry)
	if entry.GetId() != "feishu-ops" || entry.GetHasCredentials() || entry.GetConnectionState() != im.StateDisabled {
		t.Fatalf("unexpected upserted entry: %+v", entry)
	}

	select {
	case ev := <-busCh:
		if clefpb.SyncTopic(ev.Topic) != clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY ||
			clefpb.SyncDeltaOp(ev.DeltaOp) != clefpb.SyncDeltaOp_SYNC_DELTA_OP_IM_UPDATED {
			t.Fatalf("unexpected sync delta: topic=%d op=%d", ev.Topic, ev.DeltaOp)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SYNC_DELTA_OP_IM_UPDATED")
	}

	secretVal := "super-secret-feishu-token-987654"
	gw.ApplyHostSecrets(map[string]string{"im:feishu-ops": secretVal}, nil)

	listMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_IM_CHANNELS_LIST, nil)
	if err != nil {
		t.Fatalf("list failed: %v", err)
	}
	listResp := listMsg.(*clefpb.ImChannelsListResponse)
	if len(listResp.GetChannels()) != 1 || !listResp.GetChannels()[0].GetHasCredentials() {
		t.Fatalf("expected 1 channel with HasCredentials=true, got %+v", listResp.GetChannels())
	}
	rawState, err := os.ReadFile(filepath.Join(solirHome, "meta", "gateway_state.json"))
	if err != nil {
		t.Fatalf("read gateway_state.json: %v", err)
	}
	if strings.Contains(string(rawState), secretVal) {
		t.Fatal("gateway_state.json leaked IM secret material")
	}

	if err := gw.Close(); err != nil {
		t.Fatalf("close first gateway: %v", err)
	}

	gw2 := newIMTestGateway(t, solirHome, userHome, nil)
	defer func() { _ = gw2.Close() }()

	listMsg2, err := invokeDirectOp(t, gw2, clefpb.ClefOp_CLEF_OP_IM_CHANNELS_LIST, nil)
	if err != nil {
		t.Fatalf("list after restart failed: %v", err)
	}
	restored := listMsg2.(*clefpb.ImChannelsListResponse).GetChannels()
	if len(restored) != 1 || restored[0].GetId() != "feishu-ops" || restored[0].GetLocale() != "zh-CN" || restored[0].GetHasCredentials() {
		t.Fatalf("unexpected restored IM channels: %+v", restored)
	}

	toggleMsg, err := invokeDirectOp(t, gw2, clefpb.ClefOp_CLEF_OP_IM_CHANNEL_TOGGLE, &clefpb.ImChannelToggleRequest{
		Id:      "feishu-ops",
		Enabled: false,
	})
	if err != nil {
		t.Fatalf("toggle failed: %v", err)
	}
	if toggleMsg.(*clefpb.ImChannelEntry).GetEnabled() {
		t.Fatal("expected channel disabled after toggle")
	}

	delMsg, err := invokeDirectOp(t, gw2, clefpb.ClefOp_CLEF_OP_IM_CHANNEL_DELETE, &clefpb.ImChannelDeleteRequest{
		Id: "feishu-ops",
	})
	if err != nil {
		t.Fatalf("delete failed: %v", err)
	}
	if !delMsg.(*clefpb.ImChannelDeleteResponse).GetDeleted() {
		t.Fatal("expected deleted=true")
	}
	listMsg3, err := invokeDirectOp(t, gw2, clefpb.ClefOp_CLEF_OP_IM_CHANNELS_LIST, nil)
	if err != nil {
		t.Fatalf("list after delete failed: %v", err)
	}
	if len(listMsg3.(*clefpb.ImChannelsListResponse).GetChannels()) != 0 {
		t.Fatalf("expected 0 channels after delete, got %+v", listMsg3)
	}
}

func TestIMCallbackResolvesDecisionGateAndDispatchesDAG(t *testing.T) {
	ackCh := make(chan map[string]any, 2)
	taskRanCh := make(chan string, 2)

	var srvURL string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/callback/ws/endpoint":
			wsURL := "wss" + strings.TrimPrefix(srvURL, "https") + "/ws/feishu"
			w.Header().Set("Content-Type", "application/json")
			if err := json.NewEncoder(w).Encode(map[string]any{
				"code": 0,
				"data": map[string]any{"URL": wsURL},
			}); err != nil {
				return
			}
		case "/open-apis/auth/v3/tenant_access_token/internal":
			w.Header().Set("Content-Type", "application/json")
			if _, err := io.WriteString(w, `{"code":0,"tenant_access_token":"tok-gate"}`); err != nil {
				return
			}
		case "/open-apis/im/v1/messages":
			w.Header().Set("Content-Type", "application/json")
			if _, err := io.WriteString(w, `{"code":0,"msg":"ok"}`); err != nil {
				return
			}
		case "/ws/feishu":
			conn, rw, ok := acceptIMClefTestWS(w, r)
			if !ok {
				return
			}
			defer func() { _ = conn.Close() }()

			cb := `{"header":{"event_id":"ev-gate-1","event_type":"card.action.trigger"},"event":{"operator":{"name":"Alice"},"context":{"open_chat_id":"oc_rel"},"action":{"value":{"taskId":"gate:proj-im:gate-staging","decision":"approved"}}}}`
			if err := writeIMClefTestWSFrame(conn, []byte(cb)); err != nil {
				return
			}
			raw, err := readIMClefTestWSFrame(rw.Reader)
			if err == nil {
				var ack map[string]any
				if json.Unmarshal(raw, &ack) == nil {
					ackCh <- ack
				}
			}
			for {
				if _, rErr := readIMClefTestWSFrame(rw.Reader); rErr != nil {
					return
				}
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	solirHome := t.TempDir()
	userHome := t.TempDir()
	gw := newIMTestGateway(t, solirHome, userHome, &im.WSDialConfig{
		AllowTestLoopback: true,
		TLSConfig:         clefTestTLSConfig(srv),
	})
	defer func() { _ = gw.Close() }()

	projDir := filepath.Join(userHome, "im-proj")
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-im"] = &clefpb.Project{Id: "proj-im", Name: "IM Proj", Dir: projDir}
	gw.stateMu.Unlock()

	gw.toolExecHook = func(_ context.Context, _, _, _, prompt string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		taskRanCh <- prompt
		return parsedCLIOutput{Text: "checks passed"}, nil
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_CREATE, &clefpb.DagGateCreateRequest{
		ProjectId: "proj-im",
		GateId:    "gate-staging",
		Title:     "Staging Verification Gate",
		Prompt:    "Approve staging verification?",
	}); err != nil {
		t.Fatalf("create gate failed: %v", err)
	}
	dispMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH, &clefpb.DagDispatchRequest{
		ProjectId: "proj-im",
		TaskId:    "task-verify",
		Title:     "Verify Staging Build",
		ToolId:    "claude",
		GateId:    "gate-staging",
		Prompt:    "verify staging build checks",
	})
	if err != nil {
		t.Fatalf("dispatch gated task failed: %v", err)
	}
	if !dispMsg.(*clefpb.DagDispatchResponse).GetRefused() {
		t.Fatal("expected gated task refused while gate unresolved")
	}

	gw.ApplyHostSecrets(map[string]string{"im:feishu-gate": "feishu-gate-secret"}, nil)
	if _, err := gw.IMManager().UpsertChannel(im.ChannelConfig{
		ID:               "feishu-gate",
		Provider:         im.ProviderFeishu,
		DisplayName:      "Feishu Gate",
		AppID:            "cli_gate",
		DefaultChatID:    "oc_rel",
		DefaultProjectID: "proj-im",
		Enabled:          true,
		EndpointOverride: srv.URL,
	}); err != nil {
		t.Fatalf("upsert feishu channel failed: %v", err)
	}

	select {
	case ack := <-ackCh:
		if ack["code"] != float64(200) {
			t.Fatalf("expected code 200 ack for gate resolution, got %+v", ack)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for feishu gate ack")
	}

	select {
	case ranPrompt := <-taskRanCh:
		if ranPrompt != "verify staging build checks" {
			t.Fatalf("unexpected dispatched task prompt %q", ranPrompt)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for gated DAG task dispatch after IM approval")
	}

	dagSnap := gw.orch.GetDAG("proj-im")
	if len(dagSnap.GetGates()) != 1 || !dagSnap.GetGates()[0].GetResolved() || !dagSnap.GetGates()[0].GetApproved() {
		t.Fatalf("expected resolved approved gate, got %+v", dagSnap.GetGates())
	}
	if dagSnap.GetGates()[0].GetResolvedBy() != "im:feishu:Alice" {
		t.Fatalf("resolvedBy = %q, want im:feishu:Alice", dagSnap.GetGates()[0].GetResolvedBy())
	}
	persistedBytes, err := os.ReadFile(filepath.Join(solirHome, "meta", "gateway_state.json"))
	if err != nil {
		t.Fatalf("read persisted state: %v", err)
	}
	if !strings.Contains(string(persistedBytes), "im:feishu:Alice") {
		t.Fatal("expected resolved gate persisted in gateway_state.json")
	}
}

func TestIMCallbackEnforcesINV09RefusalAndNotifyApproval(t *testing.T) {
	pushFrameCh := make(chan string, 8)
	ackCh := make(chan map[string]any, 8)
	postCh := make(chan map[string]any, 8)
	wsReadyCh := make(chan struct{}, 2)

	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/apps.connections.open":
			wsURL := "ws" + strings.TrimPrefix(srvURL, "http") + "/slack/ws"
			w.Header().Set("Content-Type", "application/json")
			if err := json.NewEncoder(w).Encode(map[string]any{"ok": true, "url": wsURL}); err != nil {
				return
			}
		case "/api/chat.postMessage":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err == nil {
				postCh <- body
			}
			w.Header().Set("Content-Type", "application/json")
			if _, err := io.WriteString(w, `{"ok":true}`); err != nil {
				return
			}
		case "/slack/ws":
			conn, rw, ok := acceptIMClefTestWS(w, r)
			if !ok {
				return
			}
			defer func() { _ = conn.Close() }()

			if err := writeIMClefTestWSFrame(conn, []byte(`{"type":"hello"}`)); err != nil {
				return
			}
			select {
			case wsReadyCh <- struct{}{}:
			default:
			}
			doneRead := make(chan struct{})
			go func() {
				defer close(doneRead)
				for {
					raw, rErr := readIMClefTestWSFrame(rw.Reader)
					if rErr != nil {
						return
					}
					var ack map[string]any
					if json.Unmarshal(raw, &ack) == nil {
						ackCh <- ack
					}
				}
			}()
			for {
				select {
				case frame := <-pushFrameCh:
					if err := writeIMClefTestWSFrame(conn, []byte(frame)); err != nil {
						return
					}
				case <-doneRead:
					return
				}
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	solirHome := t.TempDir()
	userHome := t.TempDir()
	gw := newIMTestGateway(t, solirHome, userHome, &im.WSDialConfig{AllowTestLoopback: true})
	defer func() { _ = gw.Close() }()

	busCh, unsub := gw.cfg.Bus.Subscribe()
	defer unsub()

	gw.ApplyHostSecrets(map[string]string{"im:slack-allow": "xapp-inv09-secret"}, nil)
	if _, err := gw.IMManager().UpsertChannel(im.ChannelConfig{
		ID:                      "slack-allow",
		Provider:                im.ProviderSlack,
		DisplayName:             "Slack Approver",
		DefaultChatID:           "C_INV09",
		Enabled:                 true,
		AllowNonRedlineApproval: true,
		EndpointOverride:        srv.URL,
	}); err != nil {
		t.Fatalf("upsert slack-allow failed: %v", err)
	}
	if _, err := gw.IMManager().UpsertChannel(im.ChannelConfig{
		ID:                      "slack-readonly",
		Provider:                im.ProviderSlack,
		DisplayName:             "Slack ReadOnly",
		DefaultChatID:           "C_RO",
		Enabled:                 false,
		AllowNonRedlineApproval: false,
		EndpointOverride:        srv.URL,
	}); err != nil {
		t.Fatalf("upsert slack-readonly failed: %v", err)
	}

	select {
	case <-wsReadyCh:
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for slack ws connection")
	}

	waitConnected := time.After(4 * time.Second)
	for {
		if st, ok := gw.IMManager().GetChannel("slack-allow"); ok && st.ConnectionState == im.StateConnected {
			break
		}
		select {
		case <-busCh:
		case <-waitConnected:
			t.Fatal("timed out waiting for slack-allow connected state")
		}
	}

	gw.recordApproval(&clefpb.ApprovalRecord{
		ApprovalId:  "ap-crit-1",
		ProjectId:   "proj-1",
		Kind:        clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS,
		RiskLevel:   clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		Action:      "api.untrusted.example",
		ImpactScope: "Outbound HTTPS access to api.untrusted.example",
		Status:      clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING,
	})
	gw.recordApproval(&clefpb.ApprovalRecord{
		ApprovalId:  "ap-high-1",
		ProjectId:   "proj-1",
		Kind:        clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:   clefpb.RiskLevel_RISK_LEVEL_HIGH,
		Action:      "deploy production",
		ImpactScope: "production cluster",
		Status:      clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING,
	})
	gw.recordApproval(&clefpb.ApprovalRecord{
		ApprovalId:  "ap-low-allow",
		ProjectId:   "proj-1",
		Kind:        clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:   clefpb.RiskLevel_RISK_LEVEL_UNSPECIFIED,
		Action:      "run unit tests",
		ImpactScope: "local workspace",
		Status:      clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING,
	})
	gw.recordApproval(&clefpb.ApprovalRecord{
		ApprovalId:  "ap-low-denied-ch",
		ProjectId:   "proj-1",
		Kind:        clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:   clefpb.RiskLevel_RISK_LEVEL_UNSPECIFIED,
		Action:      "format markdown",
		ImpactScope: "docs folder",
		Status:      clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING,
	})

	harness := startSecurityApprovalHarness(t, gw, clefpb.GrantScope_GRANT_SCOPE_ONCE)
	defer harness.close()
	if _, _, err := gw.RequestApproval(context.Background(), nil, &clefpb.ApprovalRequest{
		ApprovalId:     "ap-notify-1",
		ProjectId:      "proj-1",
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		TargetResource: "notify-target",
		ImpactScope:    "test notification push",
	}); err != nil {
		t.Fatalf("RequestApproval failed: %v", err)
	}

	notifyDeadline := time.After(4 * time.Second)
	for {
		select {
		case msg := <-postCh:
			rawMsg, mErr := json.Marshal(msg)
			if mErr == nil && strings.Contains(string(rawMsg), "ap-notify-1") {
				goto notifyVerified
			}
		case <-notifyDeadline:
			t.Fatal("timed out waiting for RequestApproval IM card notification")
		}
	}
notifyVerified:

	pushFrameCh <- `{"envelope_id":"env-crit","type":"interactive","payload":{"type":"block_actions","user":{"username":"mallory"},"channel":{"id":"C_INV09"},"actions":[{"action_id":"a","value":"ap-crit-1:approved"}]}}`
	select {
	case ack := <-ackCh:
		payloadMap, _ := ack["payload"].(map[string]any)
		errText, _ := payloadMap["error"].(string)
		if ack["envelope_id"] != "env-crit" || payloadMap["ok"] != false || !strings.Contains(errText, "INV-09") {
			t.Fatalf("expected INV-09 refusal ack for CRITICAL approval, got %+v", ack)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for CRITICAL refusal ack")
	}
	if rec := gw.approvalSnapshot("ap-crit-1"); rec == nil || rec.GetStatus() != clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
		t.Fatalf("CRITICAL approval must remain PENDING after IM callback, got %+v", rec)
	}

	pushFrameCh <- `{"envelope_id":"env-high","type":"interactive","payload":{"type":"block_actions","user":{"username":"mallory"},"channel":{"id":"C_INV09"},"actions":[{"action_id":"a","value":"ap-high-1:approved"}]}}`
	select {
	case ack := <-ackCh:
		payloadMap, _ := ack["payload"].(map[string]any)
		errText, _ := payloadMap["error"].(string)
		if ack["envelope_id"] != "env-high" || payloadMap["ok"] != false || !strings.Contains(errText, "INV-09") {
			t.Fatalf("expected INV-09 refusal ack for HIGH approval, got %+v", ack)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for HIGH refusal ack")
	}
	if rec := gw.approvalSnapshot("ap-high-1"); rec == nil || rec.GetStatus() != clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
		t.Fatalf("HIGH approval must remain PENDING after IM callback, got %+v", rec)
	}

	if err := gw.handleIMCardAction(context.Background(), im.CardActionEvent{
		ChannelID: "slack-readonly",
		Provider:  im.ProviderSlack,
		TargetID:  "ap-low-denied-ch",
		Decision:  "approved",
		Actor:     "alice",
	}); err == nil || !strings.Contains(err.Error(), "INV-09") {
		t.Fatalf("expected INV-09 refusal when channel disallows non-redline approvals, got %v", err)
	}
	if rec := gw.approvalSnapshot("ap-low-denied-ch"); rec == nil || rec.GetStatus() != clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
		t.Fatalf("channel-disallowed approval must remain PENDING, got %+v", rec)
	}

	pushFrameCh <- `{"envelope_id":"env-low","type":"interactive","payload":{"type":"block_actions","user":{"username":"alice"},"channel":{"id":"C_INV09"},"actions":[{"action_id":"a","value":"ap-low-allow:approved"}]}}`
	select {
	case ack := <-ackCh:
		payloadMap, _ := ack["payload"].(map[string]any)
		if ack["envelope_id"] != "env-low" || payloadMap["ok"] != true {
			t.Fatalf("expected ok=true ack for non-redline approval, got %+v", ack)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for low-risk approval ack")
	}
	lowRec := gw.approvalSnapshot("ap-low-allow")
	if lowRec == nil ||
		lowRec.GetStatus() != clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED ||
		lowRec.GetGrantScope() != clefpb.GrantScope_GRANT_SCOPE_ONCE ||
		lowRec.GetServerStampHex() == "" {
		t.Fatalf("expected non-redline approval resolved with Guardian stamp, got %+v", lowRec)
	}

	receipts := gw.Guardian().ListReceipts(20, "")
	if len(receipts) < 3 {
		t.Fatalf("expected signed Guardian audit receipts for IM callbacks, got %d", len(receipts))
	}
	for _, r := range receipts {
		if !gw.Guardian().VerifyReceipt(r) {
			t.Fatalf("invalid audit receipt signature: %+v", r)
		}
	}
}
