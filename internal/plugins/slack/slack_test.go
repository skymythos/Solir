package slack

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

func TestSlackBlocks(t *testing.T) {
	blocks := BuildReplyBlocks("Status", "Checks passed", []BlockActionButton{{Label: "Retry", Nonce: "sn-1", Value: "retry"}})
	if len(blocks) != 3 {
		t.Fatalf("expected 3 blocks, got %d", len(blocks))
	}
	apprBlocks := BuildApprovalDeepLinkBlocks("Approve", "slack_send_message", "Post summary", "solir://approvals/ap-9")
	if len(apprBlocks) != 3 {
		t.Fatalf("expected 3 approval blocks, got %d", len(apprBlocks))
	}
}

type mockSlackServer struct {
	srv    *httptest.Server
	acks   chan string
	posted chan map[string]any
	wsPush chan string
}

func newMockSlackServer(t *testing.T) *mockSlackServer {
	t.Helper()
	m := &mockSlackServer{
		acks:   make(chan string, 16),
		posted: make(chan map[string]any, 8),
		wsPush: make(chan string, 16),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /auth.test", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":      true,
			"team":    "AcmeEng",
			"user":    "solirbot",
			"user_id": "U_SOLIR",
			"bot_id":  "B_SOLIR",
		})
	})
	mux.HandleFunc("POST /apps.connections.open", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":  true,
			"url": "ws://" + r.Host + "/socket",
		})
	})
	mux.HandleFunc("GET /socket", func(w http.ResponseWriter, r *http.Request) {
		m.serveMockSocket(w, r)
	})
	mux.HandleFunc("POST /chat.postMessage", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		m.posted <- body
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "ts": "1730000001.100"})
	})
	mux.HandleFunc("GET /conversations.list", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok": true,
			"channels": []map[string]any{
				{"id": "C_ENG", "name": "engineering", "is_member": true},
			},
		})
	})
	mux.HandleFunc("GET /conversations.history", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok": true,
			"messages": []map[string]any{
				{"ts": "1730000000.001", "user": "U_DEV", "text": "status update"},
			},
		})
	})
	m.srv = httptest.NewServer(mux)
	return m
}

func (m *mockSlackServer) serveMockSocket(w http.ResponseWriter, r *http.Request) {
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
			op, payload, rErr := readSlackClientWSFrame(rw.Reader)
			if rErr != nil {
				return
			}
			if op != byte(websocket.MessageText) {
				continue
			}
			var ack struct {
				EnvelopeID string `json:"envelope_id"`
			}
			if json.Unmarshal(payload, &ack) == nil && ack.EnvelopeID != "" {
				m.acks <- ack.EnvelopeID
			}
		}
	}()

	_ = writeServerTextWSFrame(conn, []byte(`{"type":"hello"}`))
	for {
		select {
		case <-done:
			return
		case msg := <-m.wsPush:
			if wErr := writeServerTextWSFrame(conn, []byte(msg)); wErr != nil {
				return
			}
		}
	}
}

func readSlackClientWSFrame(br *bufio.Reader) (byte, []byte, error) {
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

func writeServerTextWSFrame(w io.Writer, payload []byte) error {
	var hdr [10]byte
	hdr[0] = 0x80 | byte(websocket.MessageText)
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

func TestSlackSocketModeAckInboundAndTools(t *testing.T) {
	defer goleak.VerifyNone(t)

	srv := newMockSlackServer(t)
	defer srv.srv.Close()

	store, err := bridgeindex.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	inboundCh := make(chan plugins.IMInboundEvent, 8)
	cardCh := make(chan string, 4)
	rt := NewRuntime(RuntimeConfig{
		Client:      &Client{HTTPClient: srv.srv.Client()},
		BridgeIndex: store,
		OnInboundEvent: func(_ context.Context, ev plugins.IMInboundEvent) error {
			inboundCh <- ev
			return nil
		},
		OnCardAction: func(_ bridgeindex.CardNonce, action string) {
			cardCh <- action
		},
	})

	ctx := t.Context()

	cfg := map[string]string{"base_url": srv.srv.URL, "dm_policy": "closed"}
	getSec := func(ref string) (string, bool) {
		switch ref {
		case KeychainRefBotToken:
			return "xoxb-test", true
		case KeychainRefAppToken:
			return "xapp-test", true
		default:
			return "", false
		}
	}

	testRes, err := rt.TestConnection(ctx, cfg, getSec)
	if err != nil || !testRes.GetOk() || testRes.GetAccountLabel() != "AcmeEng/solirbot" {
		t.Fatalf("Slack TestConnection failed: err=%v res=%+v", err, testRes)
	}
	if err := rt.Start(ctx, cfg, getSec); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rt.Stop() }()

	if err := store.PutCardNonce(bridgeindex.CardNonce{
		Nonce:           "sn-ok-1",
		ApprovalID:      "ap-slack-1",
		PluginID:        PluginID,
		OwnerID:         "U_ADMIN",
		RiskTier:        plugins.ToolRiskConfirm,
		SessionID:       "sess-s1",
		ExpiresAtUnixMs: time.Now().Add(5 * time.Minute).UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}

	verifySlackEnvelopes(t, srv, inboundCh, cardCh)
	verifySlackToolsAndDelivery(t, ctx, rt, srv)
}

func verifySlackEnvelopes(
	t *testing.T,
	srv *mockSlackServer,
	inboundCh <-chan plugins.IMInboundEvent,
	cardCh <-chan string,
) {
	t.Helper()
	srv.wsPush <- `{"envelope_id":"env-bot","type":"events_api","payload":{"event":{"type":"message","channel":"C_ENG","user":"U_SOLIR","bot_id":"B_SOLIR","text":"bot echo","ts":"1730.1"}}}`
	srv.wsPush <- `{"envelope_id":"env-dm","type":"events_api","payload":{"event":{"type":"message","channel":"D_DM1","channel_type":"im","user":"U_DEV","text":"closed dm","ts":"1730.2"}}}`
	srv.wsPush <- `{"envelope_id":"env-ok","type":"events_api","payload":{"event":{"type":"app_mention","channel":"C_ENG","channel_type":"channel","user":"U_DEV","text":"<@U_SOLIR> fix ci","ts":"1730.3","thread_ts":"1730.0"}}}`
	srv.wsPush <- `{"envelope_id":"env-card","type":"interactive","payload":{"user":{"id":"U_ADMIN"},"actions":[{"value":"{\"nonce\":\"sn-ok-1\",\"action\":\"recheck\"}"}]}}`

	acks := make(map[string]bool)
	deadline := time.After(4 * time.Second)
	for len(acks) < 4 {
		select {
		case id := <-srv.acks:
			acks[id] = true
		case <-deadline:
			t.Fatalf("timed out waiting for Slack envelope_id ACKs; got %+v", acks)
		}
	}
	select {
	case ev := <-inboundCh:
		if ev.ChatID != "C_ENG" || ev.ThreadID != "1730.0" || ev.Text != "fix ci" {
			t.Fatalf("unexpected slack inbound event: %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for Slack inbound event")
	}
	select {
	case act := <-cardCh:
		if act != "recheck" {
			t.Fatalf("unexpected interactive action: %s", act)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for Slack interactive callback")
	}
}

func verifySlackToolsAndDelivery(t *testing.T, ctx context.Context, rt *Runtime, srv *mockSlackServer) {
	t.Helper()
	for _, tc := range []struct {
		name  string
		input string
		want  string
	}{
		{"slack_list_channels", `{}`, "C_ENG"},
		{"slack_list_history", `{"channel":"C_ENG"}`, "status update"},
		{"slack_send_message", `{"channel":"C_ENG","text":"hello","title":"Update"}`, "1730000001.100"},
		{"slack_reply_thread", `{"channel":"C_ENG","thread_ts":"1730.0","text":"in thread"}`, "1730000001.100"},
		{"slack_bind_session_route", `{"channel":"C_ENG","thread_ts":"1730.0"}`, "C_ENG"},
	} {
		res, err := rt.InvokeTool(ctx, plugins.PluginToolCall{
			SessionID: "sess-s1",
			ProjectID: "proj-1",
			ToolName:  tc.name,
			Input:     json.RawMessage(tc.input),
		})
		if err != nil || !strings.Contains(res.Content[0].Text, tc.want) {
			t.Fatalf("tool %s failed: err=%v res=%+v", tc.name, err, res)
		}
	}
	if _, err := rt.DeliverReply(ctx, plugins.IMDeliveryTarget{ChatID: "C_ENG", ThreadID: "1730.0"}, "Done."); err != nil {
		t.Fatalf("DeliverReply failed: %v", err)
	}
	if _, err := rt.DeliverApprovalNotice(ctx, plugins.IMDeliveryTarget{ChatID: "C_ENG"}, plugins.IMApprovalNotice{
		Operation:   "github_merge_pr",
		Summary:     "Merge #99",
		DeepLinkURL: "solir://approvals/ap-99",
	}); err != nil {
		t.Fatalf("DeliverApprovalNotice failed: %v", err)
	}
	select {
	case msg := <-srv.posted:
		if msg["channel"] != "C_ENG" {
			t.Fatalf("unexpected posted payload: %+v", msg)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for posted Slack message")
	}
}
