package localbrowser

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestValidateActionInput(t *testing.T) {
	valid := []ActionInput{
		{Action: "tabs"},
		{Action: "observe"},
		{Action: "screenshot"},
		{Action: "navigate", URL: "https://example.com"},
		{Action: "navigate", URL: "http://127.0.0.1:3000"},
		{Action: "click", Ref: "@s1:e3"},
		{Action: "type", Selector: "#q", Text: "hello"},
		{Action: "key", Key: "Enter"},
		{Action: "scroll", DeltaY: 320},
	}
	for _, in := range valid {
		if err := ValidateActionInput(in); err != nil {
			t.Fatalf("expected valid input %+v, got error: %v", in, err)
		}
	}

	invalid := []ActionInput{
		{Action: "unknown"},
		{Action: "navigate", URL: "file:///etc/passwd"},
		{Action: "click"},
		{Action: "key", Key: "  "},
		{Action: "scroll"},
		{Action: "observe", X: new(float64(10))},
	}
	for _, in := range invalid {
		if err := ValidateActionInput(in); err == nil {
			t.Fatalf("expected invalid input %+v to fail validation", in)
		}
	}
}

func TestReadDevToolsActivePort(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "DevToolsActivePort"), []byte("9222\n/devtools/browser/abc-123\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := ReadDevToolsActivePort(dir)
	if err != nil {
		t.Fatalf("ReadDevToolsActivePort failed: %v", err)
	}
	if got != "ws://127.0.0.1:9222/devtools/browser/abc-123" {
		t.Fatalf("unexpected ws url: %q", got)
	}
}

func TestOverlayRebrandAndSelectorSafety(t *testing.T) {
	overlayJS, err := BuildOverlayJS("Clicking", 42, 84, true, "working")
	if err != nil {
		t.Fatalf("BuildOverlayJS failed: %v", err)
	}
	if !strings.Contains(overlayJS, "__solir_browser_action_overlay__") {
		t.Fatalf("expected __solir_browser_action_overlay__ in overlay script")
	}
	if strings.Contains(strings.ToLower(overlayJS), "skymythos") {
		t.Fatalf("found legacy brand identifier in overlay script")
	}
	if _, err := BuildOverlayJS("Clicking", math.NaN(), 84, true, "working"); err == nil {
		t.Fatalf("expected json.Marshal error for NaN overlay coordinate")
	}

	if !strings.Contains(ObserveSnapshotJS, "__solir_snap_seq__") ||
		!strings.Contains(ObserveSnapshotJS, "__solir_current_snap__") ||
		!strings.Contains(ObserveSnapshotJS, "data-solir-ref") ||
		!strings.Contains(ObserveSnapshotJS, "data-solir-snap") {
		t.Fatalf("expected __solir_* and data-solir-* markers in ObserveSnapshotJS")
	}
	if strings.Contains(strings.ToLower(ObserveSnapshotJS), "skymythos") {
		t.Fatalf("found legacy brand identifier in ObserveSnapshotJS")
	}

	resolveJS, err := BuildResolveTargetJS(`@s1:e1"][onclick]`, `div[bad=`, "button", "Go")
	if err != nil {
		t.Fatalf("BuildResolveTargetJS failed: %v", err)
	}
	if !strings.Contains(resolveJS, "__solir_current_snap__") ||
		!strings.Contains(resolveJS, "data-solir-snap") ||
		!strings.Contains(resolveJS, "data-solir-ref") ||
		!strings.Contains(resolveJS, "CSS.escape") ||
		!strings.Contains(resolveJS, "try {") ||
		!strings.Contains(resolveJS, "el = null;") {
		t.Fatalf("expected rebrand, CSS.escape, and guarded querySelector in BuildResolveTargetJS")
	}
	if strings.Contains(strings.ToLower(resolveJS), "skymythos") {
		t.Fatalf("found legacy brand identifier in BuildResolveTargetJS")
	}
	if strings.Contains(resolveJS, `.replace(/"/g`) {
		t.Fatalf("expected CSS.escape instead of quote stripping in BuildResolveTargetJS")
	}
}

func TestManagerAuthorizationAndEmbeddedRoundTrip(t *testing.T) {
	tmp := t.TempDir()
	mgr := NewManager(filepath.Join(tmp, "skybot-home"), filepath.Join(tmp, "user-home"))
	defer func() { _ = mgr.Close() }()

	if _, err := mgr.ExecuteAuthorized(context.Background(), "proj-1", ActionInput{Action: "tabs"}); !errors.Is(err, ErrAgentControlDisabled) {
		t.Fatalf("expected ErrAgentControlDisabled, got %v", err)
	}

	st := mgr.SetAgentControl(true)
	if !st.AgentControl || st.Mode != ModeEmbedded {
		t.Fatalf("unexpected status: %+v", st)
	}

	events := mgr.Subscribe()
	defer mgr.Unsubscribe(events)

	done := make(chan struct{})
	go func() {
		defer close(done)
		for ev := range events {
			if ev.Type == "browser_command" && ev.Command != nil {
				res := ActionResult{
					Action:     ev.Command.Input.Action,
					TargetID:   "tab-1",
					URL:        "http://127.0.0.1:3000",
					Title:      "Demo",
					SnapshotID: "s1",
					Snapshot:   "Snapshot: s1\n[s1:e1] button \"Submit\"",
				}
				if err := mgr.SubmitEmbeddedResult(ev.Command.ID, res, ""); err != nil {
					t.Errorf("SubmitEmbeddedResult failed: %v", err)
				}
				return
			}
		}
	}()

	res, err := mgr.ExecuteAuthorized(context.Background(), "proj-1", ActionInput{Action: "observe"})
	if err != nil {
		t.Fatalf("ExecuteAuthorized embedded failed: %v", err)
	}
	if res.SnapshotID != "s1" || !strings.Contains(res.Snapshot, "[s1:e1]") {
		t.Fatalf("unexpected embedded result: %+v", res)
	}
	<-done

	statusAfter := mgr.Status(context.Background())
	if len(statusAfter.Trace) < 2 {
		t.Fatalf("expected trace entries recorded, got %+v", statusAfter.Trace)
	}
}

func hasCJKRunes(s string) bool {
	for _, r := range s {
		if (r >= 0x4E00 && r <= 0x9FFF) || (r >= 0x3400 && r <= 0x4DBF) || (r >= 0xF900 && r <= 0xFAFF) {
			return true
		}
	}
	return false
}

func TestStdlibWebSocketCDPActions(t *testing.T) {
	var mu sync.Mutex
	var evaluatedExprs []string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Sec-WebSocket-Key")
		hj, ok := w.(http.Hijacker)
		if !ok {
			http.Error(w, "no hijack", http.StatusInternalServerError)
			return
		}
		conn, rw, err := hj.Hijack()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()

		accept := computeWSAccept(key)
		_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n")
		_ = rw.Flush()

		reader := bufio.NewReader(conn)
		for {
			payload, err := readMaskedClientFrame(reader)
			if err != nil {
				return
			}
			var req struct {
				ID     int             `json:"id"`
				Method string          `json:"method"`
				Params json.RawMessage `json:"params"`
			}
			if json.Unmarshal(payload, &req) != nil {
				continue
			}
			var result any
			switch req.Method {
			case "Target.getTargets":
				result = map[string]any{
					"targetInfos": []map[string]any{
						{"targetId": "t-1", "type": "page", "title": "Mock Page", "url": "https://example.com"},
					},
				}
			case "Target.attachToTarget":
				result = map[string]any{"sessionId": "sid-1"}
			case "Runtime.evaluate":
				var p struct {
					Expression string `json:"expression"`
				}
				_ = json.Unmarshal(req.Params, &p)
				mu.Lock()
				evaluatedExprs = append(evaluatedExprs, p.Expression)
				mu.Unlock()
				switch {
				case strings.Contains(p.Expression, "__solir_snap_seq__"):
					result = map[string]any{
						"result": map[string]any{
							"value": map[string]any{
								"url":        "https://example.com",
								"title":      "Mock Page",
								"snapshotId": "s2",
								"snapshot":   "Snapshot: s2\n[s2:e1] button \"Go\"",
							},
						},
					}
				case strings.Contains(p.Expression, "scrollIntoView"):
					result = map[string]any{
						"result": map[string]any{
							"value": map[string]any{"found": true, "x": 42.0, "y": 84.0},
						},
					}
				default:
					result = map[string]any{"result": map[string]any{"value": map[string]any{}}}
				}
			case "Page.captureScreenshot":
				pngStub := base64.StdEncoding.EncodeToString([]byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A})
				result = map[string]any{"data": pngStub}
			default:
				result = map[string]any{}
			}
			respBytes, _ := json.Marshal(map[string]any{"id": req.ID, "result": result})
			if err := writeUnmaskedServerFrame(conn, respBytes); err != nil {
				return
			}
		}
	}))
	defer srv.Close()

	wsURL := "ws://" + srv.Listener.Addr().String() + "/devtools/browser/mock"
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	tabsIn, err := parseActionInput(ActionInput{Action: "  tabs  "})
	if err != nil {
		t.Fatalf("parseActionInput tabs failed: %v", err)
	}
	tabsRes, err := executeCDPActionWithOptions(ctx, wsURL, true, tabsIn)
	if err != nil {
		t.Fatalf("CDP tabs failed: %v", err)
	}
	if len(tabsRes.Tabs) != 1 || tabsRes.Tabs[0].TargetID != "t-1" {
		t.Fatalf("unexpected tabs result: %+v", tabsRes)
	}

	clickIn, err := parseActionInput(ActionInput{Action: "click", Ref: " @s1:e1 ", TargetID: " t-1 ", Screenshot: true})
	if err != nil {
		t.Fatalf("parseActionInput click failed: %v", err)
	}
	if clickIn.raw.Ref != "@s1:e1" || clickIn.raw.TargetID != "t-1" {
		t.Fatalf("expected L0 parser to trim Ref and TargetID, got %+v", clickIn.raw)
	}
	clickRes, err := executeCDPActionWithOptions(ctx, wsURL, true, clickIn)
	if err != nil {
		t.Fatalf("CDP click+screenshot failed: %v", err)
	}
	if clickRes.SnapshotID != "s2" || clickRes.MIMEType != "image/png" || clickRes.Screenshot == "" {
		t.Fatalf("unexpected click result: %+v", clickRes)
	}

	mu.Lock()
	defer mu.Unlock()
	for _, expr := range evaluatedExprs {
		if hasCJKRunes(expr) {
			t.Fatalf("expected zero CJK runes in CDP runtime expression: %q", expr)
		}
	}
}

func readMaskedClientFrame(r *bufio.Reader) ([]byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	opcode := hdr[0] & 0x0F
	if opcode == 0x8 {
		return nil, io.EOF
	}
	masked := (hdr[1] & 0x80) != 0
	length := int(hdr[1] & 0x7F)
	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return nil, err
		}
		length = int(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return nil, err
		}
		rawLen := binary.BigEndian.Uint64(ext[:])
		if rawLen > 16*1024*1024 {
			return nil, io.ErrUnexpectedEOF
		}
		length = int(rawLen)
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(r, mask[:]); err != nil {
			return nil, err
		}
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(r, payload); err != nil {
		return nil, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return payload, nil
}

func writeUnmaskedServerFrame(conn net.Conn, payload []byte) error {
	var hdr [10]byte
	hdr[0] = 0x81
	idx := 2
	n := len(payload)
	switch {
	case n < 126:
		hdr[1] = byte(n)
	case n <= 65535:
		hdr[1] = 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
		idx = 4
	default:
		hdr[1] = 127
		binary.BigEndian.PutUint64(hdr[2:10], uint64(n))
		idx = 10
	}
	frame := append(hdr[:idx], payload...)
	_, err := conn.Write(frame)
	return err
}
