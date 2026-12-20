package feishulark

import (
	"bufio"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"go.uber.org/goleak"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/coder/websocket"
)

func TestPbbp2FrameRoundTrip(t *testing.T) {
	orig := Pbbp2Frame{
		SeqID:           42,
		LogID:           99,
		Service:         7,
		Method:          FrameMethodData,
		PayloadEncoding: "json",
		PayloadType:     "pb",
		Payload:         []byte(`{"hello":"world"}`),
		LogIDNew:        "trace-xyz",
		Headers: []Pbbp2Header{
			{Key: HeaderType, Value: MessageTypeEvent},
			{Key: HeaderMessageID, Value: "m-1"},
		},
	}
	raw := MarshalPbbp2Frame(orig)
	got, err := UnmarshalPbbp2Frame(raw)
	if err != nil {
		t.Fatalf("UnmarshalPbbp2Frame failed: %v", err)
	}
	if got.SeqID != 42 || got.LogID != 99 || got.Method != FrameMethodData || got.HeaderValue(HeaderType) != MessageTypeEvent || string(got.Payload) != string(orig.Payload) {
		t.Fatalf("roundtrip mismatch: %+v", got)
	}
}

func TestCardBuilders(t *testing.T) {
	replyJSON, err := BuildReplyCard("Build Summary", "All checks passed.", []CardActionButton{{Label: "Details", Nonce: "n-1", Value: "open"}})
	if err != nil || !strings.Contains(replyJSON, `"schema":"2.0"`) || !strings.Contains(replyJSON, `"n-1"`) {
		t.Fatalf("unexpected reply card: err=%v json=%s", err, replyJSON)
	}
	apprJSON, err := BuildApprovalDeepLinkCard("Approve Merge", "github_merge_pr", "Merge PR #42", "solir://approvals/ap-1")
	if err != nil || !strings.Contains(apprJSON, "INV-09") || !strings.Contains(apprJSON, "solir://approvals/ap-1") {
		t.Fatalf("unexpected approval card: err=%v json=%s", err, apprJSON)
	}
}

type mockFeishuLarkServer struct {
	srv      *httptest.Server
	acks     chan Pbbp2Frame
	sentMsgs chan map[string]any
	wsPush   chan Pbbp2Frame
}

func newMockFeishuLarkServer(t *testing.T, regionTag string) *mockFeishuLarkServer {
	t.Helper()
	m := &mockFeishuLarkServer{
		acks:     make(chan Pbbp2Frame, 8),
		sentMsgs: make(chan map[string]any, 8),
		wsPush:   make(chan Pbbp2Frame, 8),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /open-apis/auth/v3/tenant_access_token/internal", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code":                0,
			"tenant_access_token": "tok-" + regionTag,
			"expire":              7200,
		})
	})
	mux.HandleFunc("POST /callback/ws/endpoint", func(w http.ResponseWriter, r *http.Request) {
		wsURL := "ws://" + r.Host + "/ws"
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"URL": wsURL,
				"ClientConfig": map[string]any{
					"PingInterval": 5,
				},
			},
		})
	})
	mux.HandleFunc("GET /ws", func(w http.ResponseWriter, r *http.Request) {
		m.serveMockWS(w, r)
	})
	mux.HandleFunc("GET /open-apis/im/v1/chats", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"items": []map[string]any{
					{"chat_id": "oc_" + regionTag, "name": regionTag + " Chat"},
				},
			},
		})
	})
	mux.HandleFunc("GET /open-apis/im/v1/messages", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"items": []map[string]any{
					{
						"message_id": "om_hist_" + regionTag,
						"msg_type":   "text",
						"body":       map[string]string{"content": `{"text":"history item"}`},
						"sender":     map[string]string{"id": "ou_1"},
					},
				},
			},
		})
	})
	mux.HandleFunc("POST /open-apis/im/v1/messages", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		m.sentMsgs <- body
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{"message_id": "om_sent_" + regionTag},
		})
	})
	mux.HandleFunc("POST /open-apis/im/v1/messages/{id}/reply", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		m.sentMsgs <- body
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{"message_id": "om_reply_" + regionTag},
		})
	})
	m.srv = httptest.NewServer(mux)
	return m
}

func (m *mockFeishuLarkServer) serveMockWS(w http.ResponseWriter, r *http.Request) {
	hj, ok := w.(http.Hijacker)
	if !ok {
		return
	}
	conn, rw, err := hj.Hijack()
	if err != nil {
		return
	}
	defer func() { _ = conn.Close() }()

	h := sha1.Sum([]byte(strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key")) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	accept := base64.StdEncoding.EncodeToString(h[:])
	_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n")
	_ = rw.Flush()

	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			op, payload, rErr := readClientWSFrame(rw.Reader)
			if rErr != nil {
				return
			}
			if op != byte(websocket.MessageBinary) {
				continue
			}
			pb, pErr := UnmarshalPbbp2Frame(payload)
			if pErr == nil && pb.Method == FrameMethodData {
				m.acks <- pb
			}
		}
	}()

	for {
		select {
		case <-done:
			return
		case frame := <-m.wsPush:
			raw := MarshalPbbp2Frame(frame)
			_ = writeServerBinaryWSFrame(conn, raw)
		}
	}
}

func readClientWSFrame(br *bufio.Reader) (byte, []byte, error) {
	hdr := make([]byte, 2)
	if _, err := io.ReadFull(br, hdr); err != nil {
		return 0, nil, err
	}
	opcode := hdr[0] & 0x0F
	masked := (hdr[1] & 0x80) != 0
	length := uint64(hdr[1] & 0x7F)
	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			return 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			return 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(br, mask[:]); err != nil {
			return 0, nil, err
		}
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(br, payload); err != nil {
		return 0, nil, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return opcode, payload, nil
}

func writeServerBinaryWSFrame(w io.Writer, payload []byte) error {
	var hdr [10]byte
	hdr[0] = 0x80 | byte(websocket.MessageBinary)
	size := uint64(len(payload))
	n := 2
	switch {
	case size < 126:
		hdr[1] = byte(size & 0x7F)
	case size <= 0xFFFF:
		hdr[1] = 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(size&0xFFFF))
		n = 4
	default:
		hdr[1] = 127
		binary.BigEndian.PutUint64(hdr[2:10], size)
		n = 10
	}
	if _, err := w.Write(hdr[:n]); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

func verifyFeishuLarkToolsAndDelivery(
	t *testing.T,
	ctx context.Context,
	feishuRT *Runtime,
	larkRT *Runtime,
	feishuSrv *mockFeishuLarkServer,
) {
	t.Helper()
	if res, err := larkRT.InvokeTool(ctx, plugins.PluginToolCall{
		SessionID: "sess-us",
		ToolName:  "lark_list_chats",
		Input:     json.RawMessage(`{}`),
	}); err != nil || !strings.Contains(res.Content[0].Text, "oc_lark") {
		t.Fatalf("lark_list_chats failed: err=%v res=%+v", err, res)
	}
	for _, tc := range []struct {
		name  string
		input string
	}{
		{"feishu_send_message", `{"receive_id":"oc_cn_grp","text":"hi"}`},
		{"feishu_reply_message", `{"message_id":"om_cn_2","text":"reply","reply_in_thread":true}`},
		{"feishu_send_card", `{"receive_id":"oc_cn_grp","title":"T","body":"B"}`},
		{"feishu_list_messages", `{"chat_id":"oc_cn_grp"}`},
		{"feishu_bind_session_route", `{"chat_id":"oc_cn_grp","thread_id":"om_root"}`},
	} {
		if _, err := feishuRT.InvokeTool(ctx, plugins.PluginToolCall{
			SessionID: "sess-cn",
			ProjectID: "proj-1",
			ToolName:  tc.name,
			Input:     json.RawMessage(tc.input),
		}); err != nil {
			t.Fatalf("tool %s failed: %v", tc.name, err)
		}
	}
	if _, err := feishuRT.DeliverApprovalNotice(ctx, plugins.IMDeliveryTarget{ChatID: "oc_cn_grp"}, plugins.IMApprovalNotice{
		Operation:   "github_merge_pr",
		Summary:     "Merge #42",
		DeepLinkURL: "solir://approvals/ap-42",
	}); err != nil {
		t.Fatalf("DeliverApprovalNotice failed: %v", err)
	}
	select {
	case sent := <-feishuSrv.sentMsgs:
		if len(sent) == 0 {
			t.Fatal("expected non-empty sent message payload")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for sent feishu message")
	}
}

func TestDualRegionFeishuAndLarkConcurrentWSSAndTools(t *testing.T) {
	defer goleak.VerifyNone(t)

	feishuSrv := newMockFeishuLarkServer(t, "feishu")
	defer feishuSrv.srv.Close()
	larkSrv := newMockFeishuLarkServer(t, "lark")
	defer larkSrv.srv.Close()

	store, err := bridgeindex.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	inboundCh := make(chan plugins.IMInboundEvent, 8)
	cardCh := make(chan string, 4)

	feishuRT := NewRuntime(RuntimeConfig{
		Client:      &Client{HTTPClient: feishuSrv.srv.Client()},
		Spec:        RegionFeishu,
		BridgeIndex: store,
		OnInboundEvent: func(_ context.Context, ev plugins.IMInboundEvent) error {
			inboundCh <- ev
			return nil
		},
		OnCardAction: func(_ bridgeindex.CardNonce, action string) {
			cardCh <- action
		},
	})
	larkRT := NewRuntime(RuntimeConfig{
		Client:      &Client{HTTPClient: larkSrv.srv.Client()},
		Spec:        RegionLark,
		BridgeIndex: store,
		OnInboundEvent: func(_ context.Context, ev plugins.IMInboundEvent) error {
			inboundCh <- ev
			return nil
		},
	})

	ctx := t.Context()

	feishuCfg := map[string]string{"app_id": "cli_feishu_1", "base_url": feishuSrv.srv.URL, "dm_policy": "closed"}
	larkCfg := map[string]string{"app_id": "cli_lark_1", "base_url": larkSrv.srv.URL}
	getSec := func(ref string) (string, bool) {
		switch ref {
		case KeychainRefFeishuAppSecret:
			return "sec_feishu", true
		case KeychainRefLarkAppSecret:
			return "sec_lark", true
		default:
			return "", false
		}
	}

	if testRes, err := feishuRT.TestConnection(ctx, feishuCfg, getSec); err != nil || !testRes.GetOk() {
		t.Fatalf("feishu TestConnection failed: err=%v res=%+v", err, testRes)
	}
	if testRes, err := larkRT.TestConnection(ctx, larkCfg, getSec); err != nil || !testRes.GetOk() {
		t.Fatalf("lark TestConnection failed: err=%v res=%+v", err, testRes)
	}
	if err := feishuRT.Start(ctx, feishuCfg, getSec); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = feishuRT.Stop() }()
	if err := larkRT.Start(ctx, larkCfg, getSec); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = larkRT.Stop() }()

	pushAndVerifyDualInbound(t, store, feishuSrv, larkSrv, inboundCh, cardCh)
	verifyFeishuLarkToolsAndDelivery(t, ctx, feishuRT, larkRT, feishuSrv)
}

func pushAndVerifyDualInbound(
	t *testing.T,
	store *bridgeindex.Store,
	feishuSrv *mockFeishuLarkServer,
	larkSrv *mockFeishuLarkServer,
	inboundCh <-chan plugins.IMInboundEvent,
	cardCh <-chan string,
) {
	t.Helper()
	if err := store.PutCardNonce(bridgeindex.CardNonce{
		Nonce:           "nonce-ok-1",
		ApprovalID:      "ap-refresh-1",
		PluginID:        PluginIDFeishu,
		OwnerID:         "ou_admin",
		RiskTier:        plugins.ToolRiskConfirm,
		SessionID:       "sess-1",
		ExpiresAtUnixMs: time.Now().Add(5 * time.Minute).UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}

	feishuSrv.wsPush <- Pbbp2Frame{
		SeqID:   1,
		LogID:   10,
		Method:  FrameMethodData,
		Headers: []Pbbp2Header{{Key: HeaderType, Value: MessageTypeEvent}},
		Payload: []byte(`{"header":{"event_type":"im.message.receive_v1"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":"ou_cn"}},"message":{"message_id":"om_cn_1","chat_id":"oc_cn_1","chat_type":"p2p","message_type":"text","content":"{\"text\":\"should be blocked by closed dm\"}"}}}`),
	}
	feishuSrv.wsPush <- Pbbp2Frame{
		SeqID:   2,
		LogID:   11,
		Method:  FrameMethodData,
		Headers: []Pbbp2Header{{Key: HeaderType, Value: MessageTypeEvent}},
		Payload: []byte(`{"header":{"event_type":"im.message.receive_v1"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":"ou_cn"}},"message":{"message_id":"om_cn_2","chat_id":"oc_cn_grp","chat_type":"group","message_type":"text","content":"{\"text\":\"check feishu build\"}"}}}`),
	}
	larkSrv.wsPush <- Pbbp2Frame{
		SeqID:   3,
		LogID:   12,
		Method:  FrameMethodData,
		Headers: []Pbbp2Header{{Key: HeaderType, Value: MessageTypeEvent}},
		Payload: []byte(`{"header":{"event_type":"im.message.receive_v1"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":"ou_us"}},"message":{"message_id":"om_us_1","chat_id":"oc_us_dm","chat_type":"p2p","message_type":"text","content":"{\"text\":\"check lark pr\"}"}}}`),
	}
	feishuSrv.wsPush <- Pbbp2Frame{
		SeqID:   4,
		LogID:   13,
		Method:  FrameMethodData,
		Headers: []Pbbp2Header{{Key: HeaderType, Value: MessageTypeCard}},
		Payload: []byte(`{"operator":{"open_id":"ou_admin"},"action":{"value":{"nonce":"nonce-ok-1","action":"refresh"}}}`),
	}

	gotEvents := make(map[string]plugins.IMInboundEvent)
	deadline := time.After(5 * time.Second)
	for len(gotEvents) < 2 {
		select {
		case ev := <-inboundCh:
			gotEvents[ev.PluginID] = ev
		case <-deadline:
			t.Fatalf("timed out waiting for dual-region inbound events; got %+v", gotEvents)
		}
	}
	if gotEvents[PluginIDFeishu].Text != "check feishu build" || gotEvents[PluginIDLark].Text != "check lark pr" {
		t.Fatalf("unexpected inbound events: %+v", gotEvents)
	}
	select {
	case act := <-cardCh:
		if act != "refresh" {
			t.Fatalf("unexpected card action: %s", act)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for card action callback")
	}
}
