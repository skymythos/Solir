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
