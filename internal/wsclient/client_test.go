package wsclient

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func writeServerFrame(conn net.Conn, fin bool, opcode byte, payload []byte) error {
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
		return errors.New("payload too large for test helper")
	}
	frame := make([]byte, idx+n)
	copy(frame[:idx], hdr[:idx])
	copy(frame[idx:], payload)
	_, err := conn.Write(frame)
	return err
}

func readClientFrame(br *bufio.Reader) (byte, []byte, error) {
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
		return 0, nil, errors.New("unexpected 64-bit test frame")
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(br, mask[:]); err != nil {
			return 0, nil, err
		}
	}
	payload := make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(br, payload); err != nil {
			return 0, nil, err
		}
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return opcode, payload, nil
}

func TestDialAndExchangeFrames(t *testing.T) {
	headerCh := make(chan string, 1)
	receivedCh := make(chan Frame, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headerCh <- r.Header.Get("X-Custom-Auth")
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			http.Error(w, "no hijack", http.StatusInternalServerError)
			return
		}
		conn, rw, err := hijacker.Hijack()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
		sum := sha1.Sum([]byte(key + WSGUID))
		accept := base64.StdEncoding.EncodeToString(sum[:])
		reply := "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n"
		if _, err := io.WriteString(conn, reply); err != nil {
			return
		}
		if err := writeServerFrame(conn, true, OpcodePing, []byte("hb")); err != nil {
			return
		}
		op, payload, err := readClientFrame(rw.Reader)
		if err != nil {
			return
		}
		receivedCh <- Frame{Opcode: op, Payload: payload}
		if err := writeServerFrame(conn, false, OpcodeBinary, []byte("bin-")); err != nil {
			return
		}
		if err := writeServerFrame(conn, true, OpcodeContinuation, []byte("part")); err != nil {
			return
		}
		op2, payload2, err := readClientFrame(rw.Reader)
		if err != nil {
			return
		}
		receivedCh <- Frame{Opcode: op2, Payload: payload2}
		_ = writeServerFrame(conn, true, OpcodeClose, nil)
	}))
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/stream"
	headers := http.Header{"X-Custom-Auth": []string{"secret-header"}}
	conn, err := Dial(context.Background(), wsURL, headers)
	if err != nil {
		t.Fatalf("Dial failed: %v", err)
	}
	defer func() { _ = conn.Close() }()

	if got := <-headerCh; got != "secret-header" {
		t.Fatalf("expected custom header secret-header, got %q", got)
	}

	frame, err := conn.ReadFrame(context.Background())
	if err != nil {
		t.Fatalf("ReadFrame failed: %v", err)
	}
	if frame.Opcode != OpcodeBinary || !bytes.Equal(frame.Payload, []byte("bin-part")) {
		t.Fatalf("expected binary frame bin-part, got opcode=%d payload=%q", frame.Opcode, frame.Payload)
	}
	pongFrame := <-receivedCh
	if pongFrame.Opcode != OpcodePong || !bytes.Equal(pongFrame.Payload, []byte("hb")) {
		t.Fatalf("expected auto pong hb, got opcode=%d payload=%q", pongFrame.Opcode, pongFrame.Payload)
	}

	if err := conn.WriteBinary(context.Background(), []byte{0x01, 0x02, 0x03}); err != nil {
		t.Fatalf("WriteBinary failed: %v", err)
	}
	binEcho := <-receivedCh
	if binEcho.Opcode != OpcodeBinary || !bytes.Equal(binEcho.Payload, []byte{0x01, 0x02, 0x03}) {
		t.Fatalf("expected binary payload, got opcode=%d payload=%v", binEcho.Opcode, binEcho.Payload)
	}

	if _, err := conn.ReadFrame(context.Background()); !errors.Is(err, io.EOF) {
		t.Fatalf("expected io.EOF on close frame, got %v", err)
	}
}

func TestNewConnPipeTextAndPing(t *testing.T) {
	clientSide, serverSide := net.Pipe()
	defer func() { _ = clientSide.Close() }()
	defer func() { _ = serverSide.Close() }()

	c := NewConn(clientSide, nil)
	srvBR := bufio.NewReader(serverSide)

	errCh := make(chan error, 1)
	go func() {
		if err := c.WriteText(context.Background(), []byte("hello-ws")); err != nil {
			errCh <- err
			return
		}
		errCh <- c.WritePing(context.Background(), []byte("ping"))
	}()

	op1, p1, err := readClientFrame(srvBR)
	if err != nil || op1 != OpcodeText || string(p1) != "hello-ws" {
		t.Fatalf("expected text hello-ws, got op=%d p=%q err=%v", op1, p1, err)
	}
	op2, p2, err := readClientFrame(srvBR)
	if err != nil || op2 != OpcodePing || string(p2) != "ping" {
		t.Fatalf("expected ping, got op=%d p=%q err=%v", op2, p2, err)
	}
	if err := <-errCh; err != nil {
		t.Fatalf("client write error: %v", err)
	}
}

func TestCancelUnblocksReadFrame(t *testing.T) {
	clientSide, serverSide := net.Pipe()
	defer func() { _ = clientSide.Close() }()
	defer func() { _ = serverSide.Close() }()

	c := NewConn(clientSide, nil)
	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		_, err := c.ReadFrame(ctx)
		errCh <- err
	}()
	cancel()
	select {
	case err := <-errCh:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ReadFrame did not unblock after context cancellation")
	}
}
