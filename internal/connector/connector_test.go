package connector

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
)

func acceptTestWS(w http.ResponseWriter, r *http.Request) (net.Conn, *bufio.ReadWriter, bool) {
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

func writeTestServerWSFrame(conn net.Conn, payload []byte) error {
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

func readTestServerWSFrame(br *bufio.Reader) ([]byte, error) {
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

func TestPairConnectSandboxHandAndRemoteEvents(t *testing.T) {
	home := filepath.Join(t.TempDir(), "user")
	workDir := filepath.Join(home, "work", "repo")
	if err := os.MkdirAll(workDir, 0o700); err != nil {
		t.Fatal(err)
	}
	resolvedWorkDir, err := filepath.EvalSymlinks(workDir)
	if err != nil {
		resolvedWorkDir = workDir
	}

	var secretsMu sync.RWMutex
	secrets := map[string]string{}

	onlineCh := make(chan string, 1)
	eventCh := make(chan RemoteWorkspaceEvent, 2)
	serverRPCCh := make(chan Frame, 8)
	unpairedCh := make(chan bool, 1)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/skybot/local-connector/device/exchange" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"deviceId":"dev-1","token":"secret-bearer-123","tunnelPath":"/connector/v1/tunnel"}`)
			return
		}
		if r.URL.Path != "/connector/v1/tunnel" || r.Header.Get("Authorization") != "Bearer secret-bearer-123" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		conn, rw, ok := acceptTestWS(w, r)
		if !ok {
			return
		}
		defer func() { _ = conn.Close() }()
		syncBytes, _ := json.Marshal(Frame{
			Type:     "workspaces_sync",
			Revision: 1,
			Dirs:     []DispatchedDirectory{{ID: "dir-1", Path: resolvedWorkDir, Label: "repo"}},
		})
		_ = writeTestServerWSFrame(conn, syncBytes)

		var writeMu sync.Mutex
		sendFrame := func(f Frame) {
			b, _ := json.Marshal(f)
			writeMu.Lock()
			_ = writeTestServerWSFrame(conn, b)
			writeMu.Unlock()
		}
		for {
			raw, rErr := readTestServerWSFrame(rw.Reader)
			if rErr != nil {
				return
			}
			var f Frame
			if json.Unmarshal(raw, &f) != nil {
				continue
			}
			switch f.Type {
			case "rpc_response":
				serverRPCCh <- f
			case "device_rpc_request":
				switch f.Method {
				case "remote.status":
					sendFrame(Frame{
						Type:   "device_rpc_response",
						ID:     f.ID,
						Result: json.RawMessage(`{"workspaceId":"ws-1","displayName":"Alice","status":{"state":"online","revision":1}}`),
					})
					reqWrite, _ := json.Marshal(Frame{
						Type:   "rpc_request",
						ID:     "cloud-write",
						Method: "fs.write",
						Params: json.RawMessage(`{"directoryId":"dir-1","path":"hello.txt","content":"hand-ok"}`),
					})
					writeMu.Lock()
					_ = writeTestServerWSFrame(conn, reqWrite)
					writeMu.Unlock()
					reqEscape, _ := json.Marshal(Frame{
						Type:   "rpc_request",
						ID:     "cloud-escape",
						Method: "fs.read",
						Params: json.RawMessage(`{"directoryId":"dir-1","path":"../escape.txt"}`),
					})
					writeMu.Lock()
					_ = writeTestServerWSFrame(conn, reqEscape)
					writeMu.Unlock()
					evBytes, _ := json.Marshal(Frame{
						Type:           "remote_event",
						SubscriptionID: "sub-1",
						Event:          json.RawMessage(`{"conversationId":"conv-1","workspaceId":"ws-1","cursor":7,"type":"turn.running"}`),
					})
					writeMu.Lock()
					_ = writeTestServerWSFrame(conn, evBytes)
					writeMu.Unlock()
				case "remote.chat.list":
					sendFrame(Frame{
						Type:   "device_rpc_response",
						ID:     f.ID,
						Result: json.RawMessage(`{"workspaceId":"ws-1","total":1,"items":[{"id":"conv-1","title":"Cloud Chat"}]}`),
					})
				case "device.unpair":
					unpairedCh <- true
					sendFrame(Frame{Type: "device_rpc_response", ID: f.ID, Result: json.RawMessage(`{"unpaired":true}`)})
				}
			}
		}
	}))
	defer srv.Close()

	mgr := NewManager(Config{
		UserHome:    home,
		SandboxRoot: filepath.Join(t.TempDir(), "sbx"),
		GetSecret: func(key string) (string, bool) {
			secretsMu.RLock()
			v, ok := secrets[key]
			secretsMu.RUnlock()
			return v, ok
		},
		PersistSecrets: func(setMap map[string]string, deleteKeys []string) {
			secretsMu.Lock()
			maps.Copy(secrets, setMap)
			for _, k := range deleteKeys {
				delete(secrets, k)
			}
			secretsMu.Unlock()
		},
		OnTunnelOnline: func(clusterID string) {
			onlineCh <- clusterID
		},
		OnRemoteEvent: func(_ string, ev RemoteWorkspaceEvent) {
			eventCh <- ev
		},
	})
	defer func() { _ = mgr.Close() }()

	prof, err := mgr.PairAndConnect(context.Background(), srv.URL, "Staging", "lc-code-1", "Test Mac")
	if err != nil {
		t.Fatalf("PairAndConnect: %v", err)
	}
	secretKey := ClusterSecretKey(prof.ClusterID)
	secretsMu.RLock()
	tok := secrets[secretKey]
	secretsMu.RUnlock()
	if tok != "secret-bearer-123" {
		t.Fatalf("stored secret = %q, want secret-bearer-123", tok)
	}

	select {
	case cid := <-onlineCh:
		if cid != prof.ClusterID {
			t.Fatalf("online cluster = %q, want %q", cid, prof.ClusterID)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for tunnel online")
	}

	var gotWriteOK, gotEscapeErr bool
	for range 2 {
		select {
		case resp := <-serverRPCCh:
			if resp.ID == "cloud-write" && resp.Error == nil {
				gotWriteOK = true
			}
			if resp.ID == "cloud-escape" && resp.Error != nil && resp.Error.Code == "forbidden_directory" {
				gotEscapeErr = true
			}
		case <-time.After(5 * time.Second):
			t.Fatal("timed out waiting for device rpc responses")
		}
	}
	if !gotWriteOK || !gotEscapeErr {
		t.Fatalf("gotWriteOK=%v gotEscapeErr=%v", gotWriteOK, gotEscapeErr)
	}
	diskData, err := os.ReadFile(filepath.Join(resolvedWorkDir, "hello.txt"))
	if err != nil || string(diskData) != "hand-ok" {
		t.Fatalf("expected hello.txt written in jailed dir, got (%q, %v)", string(diskData), err)
	}

	select {
	case ev := <-eventCh:
		if ev.ConversationID != "conv-1" || ev.Cursor != 7 {
			t.Fatalf("unexpected remote event: %+v", ev)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for remote event")
	}

	rawList, err := mgr.CallRemoteRPC(context.Background(), prof.ClusterID, "remote.chat.list", map[string]any{"page": 1})
	if err != nil || !strings.Contains(string(rawList), `"conv-1"`) {
		t.Fatalf("CallRemoteRPC(remote.chat.list) = (%s, %v)", string(rawList), err)
	}

	snap, err := mgr.UnpairCluster(context.Background(), prof.ClusterID)
	if err != nil || len(snap.Profiles) != 0 {
		t.Fatalf("UnpairCluster = (%+v, %v)", snap, err)
	}
	select {
	case <-unpairedCh:
	case <-time.After(3 * time.Second):
		t.Fatal("expected device.unpair frame sent")
	}
	secretsMu.RLock()
	_, stillPresent := secrets[secretKey]
	secretsMu.RUnlock()
	if stillPresent {
		t.Fatal("expected credential deleted from secret store after unpair")
	}
}

func TestResponderHarnessWorkspaceAndDesktopRPCs(t *testing.T) {
	home := t.TempDir()
	sshDir := filepath.Join(home, ".ssh")
	workDir := filepath.Join(home, "repos", "app")
	if err := os.MkdirAll(sshDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		t.Fatal(err)
	}
	resolvedWork, err := filepath.EvalSymlinks(workDir)
	if err != nil {
		resolvedWork = workDir
	}

	var openedBrowserURL string
	mgr := &Manager{
		cfg: Config{
			UserHome:               home,
			SandboxRoot:            filepath.Join(t.TempDir(), "sbx"),
			DesktopVSCodeAvailable: true,
			OpenBrowserURL: func(_ context.Context, rawURL string) (bool, error) {
				openedBrowserURL = rawURL
				return true, nil
			},
		},
		profiles: map[string]ClusterProfile{
			"c1": {
				ClusterID:   "c1",
				EndpointURL: "https://cloud.example.com",
				Paired:      true,
				State:       StateOnline,
				Directories: []DispatchedDirectory{{ID: "dir-1", Path: resolvedWork, Label: "app"}},
			},
		},
		activeClusterID: "c1",
	}

	mutateResp := mgr.handleDeviceRPCRequest(context.Background(), Frame{
		Type:   "rpc_request",
		ID:     "r1",
		Method: "fs.mutate",
		Params: json.RawMessage(`{"workspaceId":"dir-1","action":"write","path":"src/main.go","contentBase64":"cGFja2FnZSBtYWluCg=="}`),
	})
	if mutateResp.Error != nil {
		t.Fatalf("fs.mutate failed: %+v", mutateResp.Error)
	}

	treeResp := mgr.handleDeviceRPCRequest(context.Background(), Frame{
		Type:   "rpc_request",
		ID:     "r2",
		Method: "fs.tree",
		Params: json.RawMessage(`{"workspaceId":"dir-1"}`),
	})
	if treeResp.Error != nil || !strings.Contains(string(treeResp.Result), `"src/main.go"`) {
		t.Fatalf("fs.tree failed: err=%+v res=%s", treeResp.Error, string(treeResp.Result))
	}

	readResp := mgr.handleDeviceRPCRequest(context.Background(), Frame{
		Type:   "rpc_request",
		ID:     "r3",
		Method: "fs.statRead",
		Params: json.RawMessage(`{"workspaceId":"dir-1","path":"src/main.go"}`),
	})
	if readResp.Error != nil || !strings.Contains(string(readResp.Result), `"cGFja2FnZSBtYWluCg=="`) {
		t.Fatalf("fs.statRead failed: err=%+v res=%s", readResp.Error, string(readResp.Result))
	}

	listDirsResp := mgr.handleDeviceRPCRequest(context.Background(), Frame{
		Type:   "rpc_request",
		ID:     "r4",
		Method: "fs.listDirs",
		Params: json.RawMessage(`{"path":"~"}`),
	})
	if listDirsResp.Error != nil || strings.Contains(string(listDirsResp.Result), `.ssh`) || !strings.Contains(string(listDirsResp.Result), `"repos"`) {
		t.Fatalf("fs.listDirs unexpected: err=%+v res=%s", listDirsResp.Error, string(listDirsResp.Result))
	}

	pickResp := mgr.handleDeviceRPCRequest(context.Background(), Frame{
		Type:   "rpc_request",
		ID:     "r5",
		Method: "fs.pickNativeDirectory",
		Params: json.RawMessage(`{"prompt":"Select repo"}`),
	})
	if pickResp.Error != nil || !strings.Contains(string(pickResp.Result), `"headlessFallbackRequired":true`) {
		t.Fatalf("fs.pickNativeDirectory expected honest headless fallback: err=%+v res=%s", pickResp.Error, string(pickResp.Result))
	}

	browserOpenResp := mgr.handleDeviceRPCRequest(context.Background(), Frame{
		Type:   "rpc_request",
		ID:     "r6",
		Method: "browser.openURL",
		Params: json.RawMessage(`{"url":"https://cloud.example.com/my-ai/import"}`),
	})
	if browserOpenResp.Error != nil || openedBrowserURL != "https://cloud.example.com/my-ai/import" {
		t.Fatalf("browser.openURL failed: err=%+v url=%q", browserOpenResp.Error, openedBrowserURL)
	}

	badBrowserResp := mgr.handleDeviceRPCRequest(context.Background(), Frame{
		Type:   "rpc_request",
		ID:     "r7",
		Method: "browser.openURL",
		Params: json.RawMessage(`{"url":"file:///etc/passwd"}`),
	})
	if badBrowserResp.Error == nil {
		t.Fatal("expected file:// browser.openURL to be rejected")
	}

	cfgResp := mgr.handleDeviceRPCRequest(context.Background(), Frame{
		Type:   "rpc_request",
		ID:     "r8",
		Method: "browser.configure",
		Params: json.RawMessage(`{"mode":"attach"}`),
	})
	if cfgResp.Error != nil {
		t.Fatalf("browser.configure failed: %+v", cfgResp.Error)
	}
	if snap := mgr.Snapshot(); snap.Profiles[0].Capabilities.BrowserMode != BrowserModeAttach {
		t.Fatalf("expected BrowserMode=attach, got %+v", snap.Profiles[0].Capabilities)
	}
}
