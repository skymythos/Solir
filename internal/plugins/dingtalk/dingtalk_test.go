package dingtalk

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

type mockDingTalkServer struct {
	srv        *httptest.Server
	pingAcks   chan map[string]any
	cbAcks     chan map[string]any
	sentMsgs   chan map[string]any
	wsPush     chan string
	lastTicket chan string
}

func newMockDingTalkServer(t *testing.T) *mockDingTalkServer {
	t.Helper()
	m := &mockDingTalkServer{
		pingAcks:   make(chan map[string]any, 4),
		cbAcks:     make(chan map[string]any, 4),
		sentMsgs:   make(chan map[string]any, 8),
		wsPush:     make(chan string, 8),
		lastTicket: make(chan string, 4),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1.0/oauth2/accessToken", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"accessToken": "dt-access-tok", "expireIn": 7200})
	})
	mux.HandleFunc("POST /v1.0/gateway/connections/open", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"endpoint": "ws://" + r.Host + "/dt/stream",
			"ticket":   "dt-ticket-77",
		})
	})
	mux.HandleFunc("POST /v1.0/robot/groupMessages/send", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-acs-dingtalk-access-token") != "dt-access-tok" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		m.sentMsgs <- body
		_ = json.NewEncoder(w).Encode(map[string]any{"processQueryKey": "q-dt-1"})
	})
	mux.HandleFunc("GET /dt/stream", func(w http.ResponseWriter, r *http.Request) {
		m.lastTicket <- r.URL.Query().Get("ticket")
		m.serveMockStream(w, r)
	})
	m.srv = httptest.NewServer(mux)
	return m
}

func (m *mockDingTalkServer) serveMockStream(w http.ResponseWriter, r *http.Request) {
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
			op, payload, rErr := readDingServerWSFrame(rw.Reader)
			if rErr != nil {
				return
			}
			if op != byte(websocket.MessageText) {
				continue
			}
			var ack map[string]any
			if json.Unmarshal(payload, &ack) == nil {
				if dataStr, ok := ack["data"].(string); ok && strings.Contains(dataStr, "echo-me") {
					m.pingAcks <- ack
				} else {
					m.cbAcks <- ack
				}
			}
		}
	}()

	for {
		select {
		case <-done:
			return
		case msg := <-m.wsPush:
			if wErr := writeDingServerWSFrame(conn, byte(websocket.MessageText), []byte(msg)); wErr != nil {
				return
			}
		}
	}
}

func readDingServerWSFrame(r *bufio.Reader) (byte, []byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	op := hdr[0] & 0x0f
	masked := hdr[1]&0x80 != 0
	length := uint64(hdr[1] & 0x7f)
	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(r, mask[:]); err != nil {
			return 0, nil, err
		}
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return op, payload, nil
}

func writeDingServerWSFrame(w io.Writer, opcode byte, payload []byte) error {
	var hdr []byte
	switch {
	case len(payload) < 126:
		hdr = []byte{0x80 | opcode, byte(len(payload) & 0x7f)}
	case len(payload) <= 65535:
		hdr = make([]byte, 4)
		hdr[0] = 0x80 | opcode
		hdr[1] = 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(len(payload)&0xffff))
	default:
		hdr = make([]byte, 10)
		hdr[0] = 0x80 | opcode
		hdr[1] = 127
		binary.BigEndian.PutUint64(hdr[2:10], uint64(len(payload)))
	}
	if _, err := w.Write(hdr); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

func TestDingTalkCards(t *testing.T) {
	interactive := BuildApprovalActionCard(plugins.IMApprovalNotice{
		ApprovalID:               "ap-1",
		Operation:                "run_test",
		Summary:                  "Run unit tests",
		AllowInteractiveDecision: true,
	})
	if _, ok := interactive["btns"]; !ok {
		t.Fatalf("expected interactive btns in card: %+v", interactive)
	}
	redline := BuildApprovalActionCard(plugins.IMApprovalNotice{
		ApprovalID:               "ap-2",
		Operation:                "grant_path",
		Summary:                  "Grant host path",
		DeepLinkURL:              "solir://approve/ap-2",
		AllowInteractiveDecision: false,
	})
	if _, ok := redline["btns"]; ok {
		t.Fatalf("redline card must not expose interactive btns: %+v", redline)
	}
	if redline["singleURL"] != "solir://approve/ap-2" {
		t.Fatalf("unexpected singleURL: %+v", redline)
	}
}

func TestDingTalkRuntimeStreamInboundCardAndTools(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	srv := newMockDingTalkServer(t)
	defer srv.srv.Close()

	idx, err := bridgeindex.Open(t.TempDir())
	if err != nil {
		t.Fatalf("bridgeindex.Open: %v", err)
	}
	defer func() { _ = idx.Close() }()

	inboundCh := make(chan plugins.IMInboundEvent, 4)
	cardActionCh := make(chan plugins.IMCardActionEvent, 4)
	boundCh := make(chan string, 4)

	rt := NewRuntime(RuntimeConfig{
		Client:      &Client{HTTPClient: srv.srv.Client()},
		BridgeIndex: idx,

		OnInboundEvent: func(_ context.Context, ev plugins.IMInboundEvent) error {
			inboundCh <- ev
			return nil
		},
		OnIMCardAction: func(_ context.Context, ev plugins.IMCardActionEvent) error {
			cardActionCh <- ev
			return nil
		},
		OnSessionRouteBound: func(sessionID, _ string) {
			boundCh <- sessionID
		},
	})

	cfg := map[string]string{
		"base_url":                   srv.srv.URL,
		"client_id":                  "ding-app-1",
		"default_chat_id":            "cid-default",
		"allow_non_redline_approval": "true",
	}
	getSecret := func(ref string) (string, bool) {
		if ref == KeychainRefClientSecret {
			return "dt-client-secret", true
		}
		return "", false
	}

	res, err := rt.TestConnection(context.Background(), cfg, getSecret)
	if err != nil || !res.GetOk() {
		t.Fatalf("TestConnection failed: res=%+v err=%v", res, err)
	}

	ctx := t.Context()
	if err := rt.Start(ctx, cfg, getSecret); err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	defer func() { _ = rt.Stop() }()

	select {
	case ticket := <-srv.lastTicket:
		if ticket != "dt-ticket-77" {
			t.Fatalf("expected ticket dt-ticket-77, got %q", ticket)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for dingtalk stream ticket")
	}

	srv.wsPush <- `{"specVersion":"1.0","type":"SYSTEM","headers":{"topic":"ping","messageId":"dt-ping-1"},"data":"{\"opaque\":\"echo-me\"}"}`
	select {
	case ack := <-srv.pingAcks:
		if ack["code"] != float64(200) {
			t.Fatalf("unexpected ping ack: %+v", ack)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for dingtalk ping ack")
	}

	srv.wsPush <- `{"specVersion":"1.0","type":"CALLBACK","headers":{"topic":"/v1.0/im/bot/messages/get","messageId":"dt-msg-1"},"data":"{\"conversationId\":\"cid-1\",\"msgId\":\"dt-m-1\",\"senderNick\":\"Alice\",\"senderStaffId\":\"staff-1\",\"text\":{\"content\":\"@Solir Fix payment callback\"}}"}`
	select {
	case ev := <-inboundCh:
		if ev.PluginID != PluginID || ev.ChatID != "cid-1" || ev.Text != "Fix payment callback" {
			t.Fatalf("unexpected inbound event: %+v", ev)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for inbound message")
	}

	srv.wsPush <- `{"specVersion":"1.0","type":"CALLBACK","headers":{"topic":"/v1.0/card/instances/callback","messageId":"dt-cb-1"},"data":"{\"conversationId\":\"cid-1\",\"senderNick\":\"Alice\",\"actionURL\":\"solir://approve/ap-dt-7\"}"}`
	select {
	case ev := <-cardActionCh:
		if ev.TargetID != "ap-dt-7" || ev.Decision != "approved" || ev.Actor != "Alice" {
			t.Fatalf("unexpected card action: %+v", ev)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for card action callback")
	}

	if _, err := rt.DeliverApprovalNotice(context.Background(), plugins.IMDeliveryTarget{}, plugins.IMApprovalNotice{
		ApprovalID:               "ap-dt-7",
		Operation:                "run_test",
		Summary:                  "Run unit tests",
		AllowInteractiveDecision: true,
	}); err != nil {
		t.Fatalf("DeliverApprovalNotice failed: %v", err)
	}
	select {
	case posted := <-srv.sentMsgs:
		if posted["openConversationId"] != "cid-default" {
			t.Fatalf("expected fallback default_chat_id cid-default, got %+v", posted)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for sent ActionCard")
	}

	if _, err := rt.InvokeTool(context.Background(), plugins.PluginToolCall{
		SessionID: "sess-dt-1",
		ToolName:  "dingtalk_bind_session_route",
		Input:     json.RawMessage(`{"chat_id":"cid-1"}`),
	}); err != nil {
		t.Fatalf("dingtalk_bind_session_route failed: %v", err)
	}
	select {
	case sid := <-boundCh:
		if sid != "sess-dt-1" {
			t.Fatalf("unexpected bound session id %q", sid)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for route bind callback")
	}
}
