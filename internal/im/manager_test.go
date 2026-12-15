package im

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
	"strings"
	"sync"
	"testing"
	"time"

	"go.uber.org/goleak"
)

func TestMain(m *testing.M) {
	goleak.VerifyTestMain(m)
}

func acceptTestIMWS(w http.ResponseWriter, r *http.Request) (net.Conn, *bufio.ReadWriter, bool) {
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
	sum := sha1.Sum([]byte(key + wsGUID))
	accept := base64.StdEncoding.EncodeToString(sum[:])
	reply := "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := io.WriteString(conn, reply); err != nil {
		_ = conn.Close()
		return nil, nil, false
	}
	return conn, rw, true
}

func writeTestServerFrame(conn net.Conn, fin bool, opcode byte, payload []byte) error {
	var hdr [10]byte
	first := opcode & 0x0F
	if fin {
		first |= 0x80
	}
	hdr[0] = first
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
		return errors.New("test frame too large")
	}
	frame := make([]byte, idx+n)
	copy(frame[:idx], hdr[:idx])
	copy(frame[idx:], payload)
	_, err := conn.Write(frame)
	return err
}

func readTestServerFrame(br *bufio.Reader) (byte, []byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(br, hdr[:]); err != nil {
		return 0, nil, err
	}
	opcode := hdr[0] & 0x0F
	masked := (hdr[1] & 0x80) != 0
	length := int(hdr[1] & 0x7F)
	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			return 0, nil, err
		}
		length = int(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			return 0, nil, err
		}
		u64 := binary.BigEndian.Uint64(ext[:])
		if u64 > 1<<20 {
			return 0, nil, errors.New("frame too large")
		}
		length = int(u64)
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(br, mask[:]); err != nil {
			return 0, nil, err
		}
	}
	buf := make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(br, buf); err != nil {
			return 0, nil, err
		}
	}
	if masked {
		for i := range buf {
			buf[i] ^= mask[i%4]
		}
	}
	return opcode, buf, nil
}

func testTLSConfigFromServer(srv *httptest.Server) *tls.Config {
	tr, ok := srv.Client().Transport.(*http.Transport)
	if !ok || tr.TLSClientConfig == nil {
		return &tls.Config{MinVersion: tls.VersionTLS12}
	}
	return tr.TLSClientConfig.Clone()
}

func TestDialWSBlocksInsecureAndPrivateTargetsByDefault(t *testing.T) {
	cases := []string{
		"ws://open.feishu.cn/ws",
		"wss://127.0.0.1:8443/ws",
		"wss://localhost:8443/ws",
		"wss://169.254.169.254/latest",
		"wss://10.0.0.1/ws",
		"http://open.feishu.cn/ws",
	}
	for _, raw := range cases {
		conn, err := DialWS(context.Background(), raw, nil, WSDialConfig{})
		if err == nil {
			_ = conn.Close()
			t.Fatalf("expected DialWS(%q) to fail closed without AllowTestLoopback", raw)
		}
	}
}

func TestDialWSTLSHandshakePingPongAndFragmentedFrames(t *testing.T) {
	pongCh := make(chan string, 1)
	echoCh := make(chan string, 1)
	headerCh := make(chan string, 1)

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headerCh <- r.Header.Get("X-Solir-Client")
		conn, rw, ok := acceptTestIMWS(w, r)
		if !ok {
			return
		}
		defer func() { _ = conn.Close() }()

		if err := writeTestServerFrame(conn, true, WSOpcodePing, []byte("hb-1")); err != nil {
			return
		}
		op, payload, err := readTestServerFrame(rw.Reader)
		if err != nil {
			return
		}
		if op == WSOpcodePong {
			pongCh <- string(payload)
		}

		if err := writeTestServerFrame(conn, false, WSOpcodeText, []byte("hello ")); err != nil {
			return
		}
		if err := writeTestServerFrame(conn, true, WSOpcodeContinuation, []byte("solir")); err != nil {
			return
		}

		op, payload, err = readTestServerFrame(rw.Reader)
		if err == nil && op == WSOpcodeText {
			echoCh <- string(payload)
		}
	}))
	defer srv.Close()

	wsURL := "wss" + strings.TrimPrefix(srv.URL, "https") + "/stream"
	headers := http.Header{"X-Solir-Client": []string{"solird-test"}}
	conn, err := DialWS(context.Background(), wsURL, headers, WSDialConfig{
		AllowTestLoopback: true,
		TLSConfig:         testTLSConfigFromServer(srv),
	})
	if err != nil {
		t.Fatalf("DialWS TLS failed: %v", err)
	}
	defer func() { _ = conn.Close() }()

	if got := <-headerCh; got != "solird-test" {
		t.Fatalf("custom header = %q, want solird-test", got)
	}

	readCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	msg, err := conn.ReadText(readCtx)
	if err != nil {
		t.Fatalf("ReadText failed: %v", err)
	}
	if string(msg) != "hello solir" {
		t.Fatalf("reassembled text = %q, want %q", string(msg), "hello solir")
	}

	select {
	case pong := <-pongCh:
		if pong != "hb-1" {
			t.Fatalf("pong payload = %q, want hb-1", pong)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for automatic pong reply")
	}

	if err := conn.WriteText(readCtx, []byte("client-ack")); err != nil {
		t.Fatalf("WriteText failed: %v", err)
	}
	select {
	case got := <-echoCh:
		if got != "client-ack" {
			t.Fatalf("server received %q, want client-ack", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for client text frame")
	}
}

func TestManagerFeishuOutboundWSCallbackAndLocalizedNotify(t *testing.T) {
	pongCh := make(chan string, 1)
	ackCh := make(chan map[string]any, 2)
	sentMsgCh := make(chan map[string]string, 4)
	cardActionCh := make(chan CardActionEvent, 2)
	inboundCh := make(chan InboundMessage, 2)
	connectedCh := make(chan struct{}, 4)

	var srvURL string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/callback/ws/endpoint":
			wsURL := "wss" + strings.TrimPrefix(srvURL, "https") + "/ws/feishu"
			w.Header().Set("Content-Type", "application/json")
			if err := json.NewEncoder(w).Encode(map[string]any{
				"code": 0,
				"msg":  "ok",
				"data": map[string]any{"URL": wsURL},
			}); err != nil {
				return
			}
		case "/open-apis/auth/v3/tenant_access_token/internal":
			w.Header().Set("Content-Type", "application/json")
			if _, err := io.WriteString(w, `{"code":0,"tenant_access_token":"t-feishu-token"}`); err != nil {
				return
			}
		case "/open-apis/im/v1/messages":
			if r.Header.Get("Authorization") != "Bearer t-feishu-token" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			var body map[string]string
			if err := json.NewDecoder(r.Body).Decode(&body); err == nil {
				sentMsgCh <- body
			}
			w.Header().Set("Content-Type", "application/json")
			if _, err := io.WriteString(w, `{"code":0,"msg":"ok"}`); err != nil {
				return
			}
		case "/ws/feishu":
			conn, rw, ok := acceptTestIMWS(w, r)
			if !ok {
				return
			}
			defer func() { _ = conn.Close() }()

			if err := writeTestServerFrame(conn, true, WSOpcodePing, []byte("feishu-ping")); err != nil {
				return
			}
			op, p, err := readTestServerFrame(rw.Reader)
			if err == nil && op == WSOpcodePong {
				pongCh <- string(p)
			}

			cardFrame := `{"header":{"event_id":"ev-card-1","event_type":"card.action.trigger"},"event":{"operator":{"open_id":"ou_1","name":"Alice"},"context":{"open_chat_id":"oc_chat_1","open_message_id":"om_1"},"action":{"value":{"taskId":"gate:proj-1:gate-1","decision":"approved"}}}}`
			if err := writeTestServerFrame(conn, true, WSOpcodeText, []byte(cardFrame)); err != nil {
				return
			}
			op, ackRaw, err := readTestServerFrame(rw.Reader)
			if err == nil && op == WSOpcodeText {
				var ack map[string]any
				if json.Unmarshal(ackRaw, &ack) == nil {
					ackCh <- ack
				}
			}

			msgFrame := `{"header":{"event_id":"ev-msg-1","event_type":"im.message.receive_v1"},"event":{"sender":{"sender_id":{"open_id":"ou_2"}},"message":{"chat_id":"oc_chat_1","content":"{\"text\":\"status\"}"}}}`
			if err := writeTestServerFrame(conn, true, WSOpcodeText, []byte(msgFrame)); err != nil {
				return
			}
			for {
				if _, _, rErr := readTestServerFrame(rw.Reader); rErr != nil {
					return
				}
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	secrets := map[string]string{"im:feishu-1": "feishu-app-secret-xyz"}
	var mgr *Manager
	mgr = NewManager(ManagerConfig{
		LookupSecret: func(key string) (string, bool) {
			v, ok := secrets[key]
			return v, ok
		},
		HostLocale: func() string { return "en-US" },
		OnInboundMessage: func(_ context.Context, msg InboundMessage) (string, error) {
			inboundCh <- msg
			return "host-status-ok", nil
		},
		OnCardAction: func(_ context.Context, ev CardActionEvent) error {
			cardActionCh <- ev
			return nil
		},
		OnStateChanged: func() {
			if mgr == nil {
				return
			}
			if st, ok := mgr.GetChannel("feishu-1"); ok && st.ConnectionState == StateConnected {
				select {
				case connectedCh <- struct{}{}:
				default:
				}
			}
		},
		WSDialConfig: WSDialConfig{
			AllowTestLoopback: true,
			TLSConfig:         testTLSConfigFromServer(srv),
		},
		ReconnectInterval: 100 * time.Millisecond,
	})
	defer func() { _ = mgr.Close() }()

	_, err := mgr.UpsertChannel(ChannelConfig{
		ID:                      "feishu-1",
		Provider:                ProviderFeishu,
		DisplayName:             "Feishu Ops",
		AppID:                   "cli_test_app",
		DefaultChatID:           "oc_chat_1",
		DefaultProjectID:        "proj-1",
		Locale:                  "en-US",
		Enabled:                 true,
		AllowNonRedlineApproval: true,
		EndpointOverride:        srv.URL,
	})
	if err != nil {
		t.Fatalf("UpsertChannel failed: %v", err)
	}

	select {
	case <-connectedCh:
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for feishu connected state")
	}

	select {
	case p := <-pongCh:
		if p != "feishu-ping" {
			t.Fatalf("unexpected pong %q", p)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for feishu pong")
	}

	select {
	case ev := <-cardActionCh:
		if ev.TargetID != "gate:proj-1:gate-1" || ev.Decision != "approved" || ev.Actor != "Alice" {
			t.Fatalf("unexpected feishu card action: %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for feishu card action")
	}

	select {
	case ack := <-ackCh:
		if ack["code"] != float64(200) || ack["event_id"] != "ev-card-1" {
			t.Fatalf("unexpected feishu ack: %+v", ack)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for feishu ws ack")
	}

	select {
	case msg := <-inboundCh:
		if msg.Text != "status" || msg.Channel != ProviderFeishu {
			t.Fatalf("unexpected feishu inbound message: %+v", msg)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for feishu inbound message")
	}

	if err := mgr.NotifyApproval(context.Background(), ApprovalNotifyInput{
		ApprovalID:  "ap-100",
		ProjectID:   "proj-1",
		Action:      "run tests",
		ImpactScope: "workspace only",
	}); err != nil {
		t.Fatalf("NotifyApproval failed: %v", err)
	}

	gotCard := false
	gotReply := false
	deadline := time.After(4 * time.Second)
	for !gotCard || !gotReply {
		select {
		case msg := <-sentMsgCh:
			if msg["msg_type"] == "interactive" {
				var card map[string]any
				if err := json.Unmarshal([]byte(msg["content"]), &card); err == nil &&
					strings.Contains(msg["content"], "ap-100") &&
					strings.Contains(msg["content"], "Approve") {
					gotCard = true
				}
			}
			if msg["msg_type"] == "text" && strings.Contains(msg["content"], "host-status-ok") {
				gotReply = true
			}
		case <-deadline:
			t.Fatalf("timed out waiting for feishu REST deliveries: gotCard=%v gotReply=%v", gotCard, gotReply)
		}
	}
}

func TestManagerSlackSocketModeOutboundEnvelopeAckAndNotify(t *testing.T) {
	ackCh := make(chan map[string]any, 2)
	postCh := make(chan map[string]any, 4)
	actionCh := make(chan CardActionEvent, 2)
	connectedCh := make(chan struct{}, 4)

	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/apps.connections.open":
			if r.Header.Get("Authorization") != "Bearer xapp-slack-secret" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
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
			conn, rw, ok := acceptTestIMWS(w, r)
			if !ok {
				return
			}
			defer func() { _ = conn.Close() }()

			if err := writeTestServerFrame(conn, true, WSOpcodeText, []byte(`{"type":"hello"}`)); err != nil {
				return
			}
			interactive := `{"envelope_id":"env-slack-42","type":"interactive","payload":{"type":"block_actions","user":{"id":"U1","username":"bob"},"channel":{"id":"C99"},"message":{"ts":"1700.1"},"actions":[{"action_id":"approve","value":"gate:proj-s:gate-s:approved"}]}}`
			if err := writeTestServerFrame(conn, true, WSOpcodeText, []byte(interactive)); err != nil {
				return
			}
			op, raw, err := readTestServerFrame(rw.Reader)
			if err == nil && op == WSOpcodeText {
				var ack map[string]any
				if json.Unmarshal(raw, &ack) == nil {
					ackCh <- ack
				}
			}
			for {
				if _, _, rErr := readTestServerFrame(rw.Reader); rErr != nil {
					return
				}
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	secrets := map[string]string{"im:slack-1": `{"app_token":"xapp-slack-secret","bot_token":"xoxb-slack-bot"}`}
	var mgr *Manager
	mgr = NewManager(ManagerConfig{
		LookupSecret: func(key string) (string, bool) {
			v, ok := secrets[key]
			return v, ok
		},
		OnCardAction: func(_ context.Context, ev CardActionEvent) error {
			actionCh <- ev
			return nil
		},
		OnStateChanged: func() {
			if mgr == nil {
				return
			}
			if st, ok := mgr.GetChannel("slack-1"); ok && st.ConnectionState == StateConnected {
				select {
				case connectedCh <- struct{}{}:
				default:
				}
			}
		},
		WSDialConfig:      WSDialConfig{AllowTestLoopback: true},
		ReconnectInterval: 100 * time.Millisecond,
	})
	defer func() { _ = mgr.Close() }()

	if _, err := mgr.UpsertChannel(ChannelConfig{
		ID:               "slack-1",
		Provider:         ProviderSlack,
		DisplayName:      "Slack Eng",
		DefaultChatID:    "C99",
		DefaultProjectID: "proj-s",
		Enabled:          true,
		EndpointOverride: srv.URL,
	}); err != nil {
		t.Fatalf("UpsertChannel slack failed: %v", err)
	}

	select {
	case <-connectedCh:
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for slack connected")
	}

	select {
	case ev := <-actionCh:
		if ev.TargetID != "gate:proj-s:gate-s" || ev.Decision != "approved" || ev.Actor != "bob" {
			t.Fatalf("unexpected slack action: %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for slack card action")
	}

	select {
	case ack := <-ackCh:
		if ack["envelope_id"] != "env-slack-42" {
			t.Fatalf("expected slack envelope_id ack, got %+v", ack)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for slack envelope ack")
	}

	if err := mgr.NotifyApproval(context.Background(), ApprovalNotifyInput{
		ApprovalID:  "ap-slack-1",
		Action:      "build preview",
		ImpactScope: "staging",
	}); err != nil {
		t.Fatalf("NotifyApproval slack failed: %v", err)
	}

	deadline := time.After(3 * time.Second)
	for {
		select {
		case msg := <-postCh:
			if msg["channel"] == "C99" && msg["blocks"] != nil {
				return
			}
		case <-deadline:
			t.Fatal("timed out waiting for slack Block Kit postMessage")
		}
	}
}

func TestManagerDingTalkStreamModeCallbackAndActionCard(t *testing.T) {
	var mu sync.Mutex
	var receivedTicket string
	pingAckCh := make(chan map[string]any, 1)
	cbAckCh := make(chan map[string]any, 1)
	cardPostCh := make(chan map[string]any, 4)
	actionCh := make(chan CardActionEvent, 2)
	connectedCh := make(chan struct{}, 4)

	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1.0/gateway/connections/open":
			wsURL := "ws" + strings.TrimPrefix(srvURL, "http") + "/dt/stream"
			w.Header().Set("Content-Type", "application/json")
			if err := json.NewEncoder(w).Encode(map[string]any{
				"endpoint": wsURL,
				"ticket":   "dt-ticket-77",
			}); err != nil {
				return
			}
		case "/v1.0/oauth2/accessToken":
			w.Header().Set("Content-Type", "application/json")
			if _, err := io.WriteString(w, `{"accessToken":"dt-access-tok"}`); err != nil {
				return
			}
		case "/v1.0/robot/groupMessages/send":
			if r.Header.Get("x-acs-dingtalk-access-token") != "dt-access-tok" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err == nil {
				cardPostCh <- body
			}
			w.Header().Set("Content-Type", "application/json")
			if _, err := io.WriteString(w, `{"processQueryKey":"q-1"}`); err != nil {
				return
			}
		case "/dt/stream":
			mu.Lock()
			receivedTicket = r.URL.Query().Get("ticket")
			mu.Unlock()
			conn, rw, ok := acceptTestIMWS(w, r)
			if !ok {
				return
			}
			defer func() { _ = conn.Close() }()

			pingFrame := `{"specVersion":"1.0","type":"SYSTEM","headers":{"topic":"ping","messageId":"dt-ping-1"},"data":"{\"opaque\":\"echo-me\"}"}`
			if err := writeTestServerFrame(conn, true, WSOpcodeText, []byte(pingFrame)); err != nil {
				return
			}
			op, raw, err := readTestServerFrame(rw.Reader)
			if err == nil && op == WSOpcodeText {
				var ack map[string]any
				if json.Unmarshal(raw, &ack) == nil {
					pingAckCh <- ack
				}
			}

			cbFrame := `{"specVersion":"1.0","type":"CALLBACK","headers":{"topic":"/v1.0/card/instances/callback","messageId":"dt-cb-1"},"data":"{\"conversationId\":\"cid-1\",\"senderNick\":\"Carol\",\"actionURL\":\"solir://approve/ap-dt-7\"}"}`
			if err := writeTestServerFrame(conn, true, WSOpcodeText, []byte(cbFrame)); err != nil {
				return
			}
			op, raw, err = readTestServerFrame(rw.Reader)
			if err == nil && op == WSOpcodeText {
				var ack map[string]any
				if json.Unmarshal(raw, &ack) == nil {
					cbAckCh <- ack
				}
			}
			for {
				if _, _, rErr := readTestServerFrame(rw.Reader); rErr != nil {
					return
				}
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	secrets := map[string]string{"im:dt-1": "dt-client-secret"}
	var mgr *Manager
	mgr = NewManager(ManagerConfig{
		LookupSecret: func(key string) (string, bool) {
			v, ok := secrets[key]
			return v, ok
		},
		OnCardAction: func(_ context.Context, ev CardActionEvent) error {
			actionCh <- ev
			return nil
		},
		OnStateChanged: func() {
			if mgr == nil {
				return
			}
			if st, ok := mgr.GetChannel("dt-1"); ok && st.ConnectionState == StateConnected {
				select {
				case connectedCh <- struct{}{}:
				default:
				}
			}
		},
		WSDialConfig:      WSDialConfig{AllowTestLoopback: true},
		ReconnectInterval: 100 * time.Millisecond,
	})
	defer func() { _ = mgr.Close() }()

	if _, err := mgr.UpsertChannel(ChannelConfig{
		ID:               "dt-1",
		Provider:         ProviderDingTalk,
		DisplayName:      "DingTalk Ops",
		AppID:            "ding-app-1",
		DefaultChatID:    "cid-1",
		Enabled:          true,
		EndpointOverride: srv.URL,
	}); err != nil {
		t.Fatalf("UpsertChannel dingtalk failed: %v", err)
	}

	select {
	case <-connectedCh:
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for dingtalk connected")
	}

	mu.Lock()
	gotTicket := receivedTicket
	mu.Unlock()
	if gotTicket != "dt-ticket-77" {
		t.Fatalf("dingtalk ticket = %q, want dt-ticket-77", gotTicket)
	}

	select {
	case ack := <-pingAckCh:
		if ack["code"] != float64(200) {
			t.Fatalf("unexpected dingtalk ping ack: %+v", ack)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for dingtalk ping ack")
	}

	select {
	case ev := <-actionCh:
		if ev.TargetID != "ap-dt-7" || ev.Decision != "approved" || ev.Actor != "Carol" {
			t.Fatalf("unexpected dingtalk card action: %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for dingtalk card action")
	}

	select {
	case ack := <-cbAckCh:
		if ack["code"] != float64(200) {
			t.Fatalf("unexpected dingtalk callback ack: %+v", ack)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for dingtalk callback ack")
	}

	if err := mgr.NotifyApproval(context.Background(), ApprovalNotifyInput{
		ApprovalID:  "ap-dt-9",
		Action:      "lint workspace",
		ImpactScope: "local repo",
	}); err != nil {
		t.Fatalf("NotifyApproval dingtalk failed: %v", err)
	}

	deadline := time.After(3 * time.Second)
	for {
		select {
		case body := <-cardPostCh:
			if body["msgtype"] == "actionCard" && body["openConversationId"] == "cid-1" {
				return
			}
		case <-deadline:
			t.Fatal("timed out waiting for dingtalk ActionCard push")
		}
	}
}
