package ws

import (
	"bufio"
	"bytes"
	"context"
	"errors"

	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"github.com/coder/websocket"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type Frame struct {
	Opcode  byte
	Payload []byte
}

const (
	OpcodeText         = byte(websocket.MessageText)
	OpcodeBinary       = byte(websocket.MessageBinary)
	OpcodePing         = 9
	OpcodePong         = 10
	OpcodeContinuation = 0
	OpcodeClose        = 8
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
		sum := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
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
	conn, _, err := Dial(t.Context(), wsURL, headers, nil)
	if err != nil {
		t.Fatalf("Dial failed: %v", err)
	}
	defer func() { _ = conn.CloseNow() }()

	if got := <-headerCh; got != "secret-header" {
		t.Fatalf("expected custom header secret-header, got %q", got)
	}

	kind, payload, err := conn.Read(t.Context())
	if err != nil {
		t.Fatalf("ReadFrame failed: %v", err)
	}
	if kind != websocket.MessageBinary || !bytes.Equal(payload, []byte("bin-part")) {
		t.Fatalf("expected binary frame bin-part, got opcode=%d payload=%q", kind, payload)
	}
	pongFrame := <-receivedCh
	if pongFrame.Opcode != OpcodePong || !bytes.Equal(pongFrame.Payload, []byte("hb")) {
		t.Fatalf("expected auto pong hb, got opcode=%d payload=%q", pongFrame.Opcode, pongFrame.Payload)
	}

	if err := conn.Write(t.Context(), websocket.MessageBinary, []byte{0x01, 0x02, 0x03}); err != nil {
		t.Fatalf("WriteBinary failed: %v", err)
	}
	binEcho := <-receivedCh
	if binEcho.Opcode != OpcodeBinary || !bytes.Equal(binEcho.Payload, []byte{0x01, 0x02, 0x03}) {
		t.Fatalf("expected binary payload, got opcode=%d payload=%v", binEcho.Opcode, binEcho.Payload)
	}

	if _, _, err := conn.Read(t.Context()); websocket.CloseStatus(err) != websocket.StatusNoStatusRcvd {
		t.Fatalf("expected close status on close frame, got %v", err)
	}
}

func TestReadCancels(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer func() { _ = conn.CloseNow() }()
		_, _, _ = conn.Read(r.Context())
	}))
	defer srv.Close()
	conn, _, err := Dial(t.Context(), "ws"+strings.TrimPrefix(srv.URL, "http"), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.CloseNow() }()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, err = conn.Read(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
}
