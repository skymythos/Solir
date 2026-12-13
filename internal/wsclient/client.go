package wsclient

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	WSGUID         = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	maxWSFrameSize = 4 << 20

	OpcodeContinuation byte = 0x0
	OpcodeText         byte = 0x1
	OpcodeBinary       byte = 0x2
	OpcodeClose        byte = 0x8
	OpcodePing         byte = 0x9
	OpcodePong         byte = 0xA
)

type Frame struct {
	Opcode  byte
	Payload []byte
}

type Conn struct {
	conn    net.Conn
	br      *bufio.Reader
	writeMu sync.Mutex
	closeMu sync.Mutex
	closed  bool
}

func NewConn(conn net.Conn, br *bufio.Reader) *Conn {
	if br == nil {
		br = bufio.NewReaderSize(conn, 64*1024)
	}
	return &Conn{conn: conn, br: br}
}

func Dial(ctx context.Context, rawURL string, headers http.Header) (*Conn, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	u, dialAddr, err := parseWSURL(rawURL)
	if err != nil {
		return nil, err
	}
	conn, err := dialTCPOrTLS(ctx, u, dialAddr)
	if err != nil {
		return nil, err
	}
	if dl, ok := ctx.Deadline(); ok {
		if setErr := conn.SetDeadline(dl); setErr != nil {
			return nil, closeConnOnErr(conn, setErr)
		}
	}
	br, err := performWSUpgrade(conn, u, headers)
	if err != nil {
		return nil, closeConnOnErr(conn, err)
	}
	if clearErr := conn.SetDeadline(time.Time{}); clearErr != nil {
		return nil, closeConnOnErr(conn, clearErr)
	}
	return &Conn{conn: conn, br: br}, nil
}

func closeConnOnErr(conn net.Conn, cause error) error {
	if cErr := conn.Close(); cErr != nil {
		slog.Debug("wsclient close on err failed", "err", cErr)
	}
	return cause
}

func parseWSURL(rawURL string) (*url.URL, string, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (u.Scheme != "ws" && u.Scheme != "wss") || u.Hostname() == "" {
		return nil, "", errors.New("invalid websocket URL")
	}
	port := u.Port()
	if port == "" {
		if u.Scheme == "wss" {
			port = "443"
		} else {
			port = "80"
		}
	}
	return u, net.JoinHostPort(u.Hostname(), port), nil
}

func dialTCPOrTLS(ctx context.Context, u *url.URL, dialAddr string) (net.Conn, error) {
	dialer := &net.Dialer{Timeout: 15 * time.Second}
	if u.Scheme == "wss" {
		tlsDialer := &tls.Dialer{
			NetDialer: dialer,
			Config:    &tls.Config{ServerName: u.Hostname(), MinVersion: tls.VersionTLS12},
		}
		return tlsDialer.DialContext(ctx, "tcp", dialAddr)
	}
	return dialer.DialContext(ctx, "tcp", dialAddr)
}

func performWSUpgrade(conn net.Conn, u *url.URL, headers http.Header) (*bufio.Reader, error) {
	keyBytes := make([]byte, 16)
	if _, err := rand.Read(keyBytes); err != nil {
		return nil, err
	}
	wsKey := base64.StdEncoding.EncodeToString(keyBytes)
	reqStr := buildUpgradeRequest(u, wsKey, headers)
	if _, err := io.WriteString(conn, reqStr); err != nil {
		return nil, err
	}
	br := bufio.NewReaderSize(conn, 64*1024)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodGet})
	if err != nil {
		return nil, err
	}
	if closeErr := resp.Body.Close(); closeErr != nil {
		return nil, closeErr
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		return nil, fmt.Errorf("websocket upgrade failed: HTTP %d", resp.StatusCode)
	}
	if resp.Header.Get("Sec-WebSocket-Accept") != computeWSAccept(wsKey) {
		return nil, errors.New("websocket Sec-WebSocket-Accept mismatch")
	}
	return br, nil
}

func buildUpgradeRequest(u *url.URL, wsKey string, headers http.Header) string {
	reqPath := u.RequestURI()
	if reqPath == "" {
		reqPath = "/"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n", reqPath, u.Host)
	for k, vals := range headers {
		canonical := http.CanonicalHeaderKey(k)
		if isReservedUpgradeHeader(canonical) {
			continue
		}
		for _, v := range vals {
			cleanVal := strings.ReplaceAll(strings.ReplaceAll(v, "\r", ""), "\n", "")
			fmt.Fprintf(&b, "%s: %s\r\n", canonical, cleanVal)
		}
	}
	fmt.Fprintf(&b, "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n", wsKey)
	return b.String()
}

func isReservedUpgradeHeader(canonical string) bool {
	switch canonical {
	case "Host", "Upgrade", "Connection", "Sec-Websocket-Key", "Sec-Websocket-Version":
		return true
	default:
		return false
	}
}

func computeWSAccept(key string) string {
	h := sha1.New()
	if _, err := h.Write([]byte(strings.TrimSpace(key) + WSGUID)); err != nil {
		return ""
	}
	return base64.StdEncoding.EncodeToString(h.Sum(nil))
}

func (w *Conn) Close() error {
	w.closeMu.Lock()
	if w.closed {
		w.closeMu.Unlock()
		return nil
	}
	w.closed = true
	w.closeMu.Unlock()

	w.writeMu.Lock()
	writeErr := w.writeControlLocked(OpcodeClose, nil)
	w.writeMu.Unlock()
	closeErr := w.conn.Close()
	if closeErr != nil {
		return closeErr
	}
	return writeErr
}

func (w *Conn) WriteText(ctx context.Context, payload []byte) error {
	return w.writeDataFrame(ctx, OpcodeText, payload)
}

func (w *Conn) WriteBinary(ctx context.Context, payload []byte) error {
	return w.writeDataFrame(ctx, OpcodeBinary, payload)
}

func (w *Conn) WritePing(ctx context.Context, payload []byte) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	w.writeMu.Lock()
	defer w.writeMu.Unlock()
	if dl, ok := ctx.Deadline(); ok {
		if err := w.conn.SetWriteDeadline(dl); err != nil {
			return err
		}
		defer func() {
			if resetErr := w.conn.SetWriteDeadline(time.Time{}); resetErr != nil {
				slog.Debug("wsclient reset write deadline failed", "err", resetErr)
			}
		}()
	}
	return w.writeControlLocked(OpcodePing, payload)
}

func (w *Conn) writeDataFrame(ctx context.Context, opcode byte, payload []byte) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	w.writeMu.Lock()
	defer w.writeMu.Unlock()
	if dl, ok := ctx.Deadline(); ok {
		if err := w.conn.SetWriteDeadline(dl); err != nil {
			return err
		}
		defer func() {
			if resetErr := w.conn.SetWriteDeadline(time.Time{}); resetErr != nil {
				slog.Debug("wsclient reset write deadline failed", "err", resetErr)
			}
		}()
	}
	return w.writeFrameLocked(opcode, payload)
}

func (w *Conn) ReadText(ctx context.Context) ([]byte, error) {
	frame, err := w.ReadFrame(ctx)
	if err != nil {
		return nil, err
	}
	return frame.Payload, nil
}

func (w *Conn) ReadFrame(ctx context.Context) (Frame, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	var msgBuf bytes.Buffer
	var firstOpcode byte
	for {
		if err := ctx.Err(); err != nil {
			return Frame{}, err
		}
		fin, opcode, payload, err := w.readNextFrame(ctx)
		if err != nil {
			return Frame{}, err
		}
		if handled, ctrlErr := w.handleControlFrame(opcode, payload); handled {
			if ctrlErr != nil {
				return Frame{}, ctrlErr
			}
			continue
		}
		done, appendErr := appendDataFrame(&msgBuf, &firstOpcode, opcode, payload, fin)
		if appendErr != nil {
			return Frame{}, appendErr
		}
		if done {
			return Frame{Opcode: firstOpcode, Payload: msgBuf.Bytes()}, nil
		}
	}
}

func appendDataFrame(msgBuf *bytes.Buffer, firstOpcode *byte, opcode byte, payload []byte, fin bool) (bool, error) {
	if opcode != OpcodeText && opcode != OpcodeBinary && opcode != OpcodeContinuation {
		return false, nil
	}
	if *firstOpcode == 0 && opcode != OpcodeContinuation {
		*firstOpcode = opcode
	}
	if msgBuf.Len()+len(payload) > maxWSFrameSize {
		return false, errors.New("websocket message exceeds limit")
	}
	msgBuf.Write(payload)
	return fin, nil
}

func (w *Conn) handleControlFrame(opcode byte, payload []byte) (bool, error) {
	switch opcode {
	case OpcodeClose:
		return true, io.EOF
	case OpcodePing:
		return true, w.writePong(payload)
	case OpcodePong:
		return true, nil
	default:
		return false, nil
	}
}

func (w *Conn) readNextFrame(ctx context.Context) (bool, byte, []byte, error) {
	if ctx == nil {
		return w.readRawFrame()
	}
	if err := ctx.Err(); err != nil {
		return false, 0, nil, err
	}
	dl, hasDeadline := ctx.Deadline()
	if hasDeadline {
		if err := w.conn.SetReadDeadline(dl); err != nil {
			return false, 0, nil, err
		}
	}
	stopCancel := context.AfterFunc(ctx, func() {
		if err := w.conn.SetReadDeadline(time.Now()); err != nil {
			slog.Debug("wsclient cancel read deadline failed", "err", err)
		}
	})
	defer func() {
		stopCancel()
		if ctx.Err() == nil {
			if resetErr := w.conn.SetReadDeadline(time.Time{}); resetErr != nil {
				slog.Debug("wsclient reset read deadline failed", "err", resetErr)
			}
		}
	}()
	fin, op, payload, err := w.readRawFrame()
	if err != nil && ctx.Err() != nil {
		return false, 0, nil, ctx.Err()
	}
	return fin, op, payload, err
}

func (w *Conn) writePong(payload []byte) error {
	w.writeMu.Lock()
	defer w.writeMu.Unlock()
	return w.writeControlLocked(OpcodePong, payload)
}

func (w *Conn) writeControlLocked(opcode byte, payload []byte) error {
	if len(payload) > 125 {
		payload = payload[:125]
	}
	return w.writeFrameLocked(opcode, payload)
}

func (w *Conn) writeFrameLocked(opcode byte, payload []byte) error {
	var hdr [14]byte
	hdr[0] = 0x80 | (opcode & 0x0F)
	n := len(payload)
	idx := 2
	switch {
	case n < 126:
		hdr[1] = 0x80 | byte(n)
	case n <= 65535:
		hdr[1] = 0x80 | 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
		idx = 4
	default:
		hdr[1] = 0x80 | 127
		binary.BigEndian.PutUint64(hdr[2:10], uint64(n))
		idx = 10
	}
	var mask [4]byte
	if _, err := rand.Read(mask[:]); err != nil {
		return err
	}
	copy(hdr[idx:idx+4], mask[:])
	idx += 4

	frame := make([]byte, idx+n)
	copy(frame[:idx], hdr[:idx])
	for i := range n {
		frame[idx+i] = payload[i] ^ mask[i%4]
	}
	_, err := w.conn.Write(frame)
	return err
}

func (w *Conn) readRawFrame() (bool, byte, []byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(w.br, hdr[:]); err != nil {
		return false, 0, nil, err
	}
	fin := (hdr[0] & 0x80) != 0
	opcode := hdr[0] & 0x0F
	masked := (hdr[1] & 0x80) != 0
	length, err := readWSFrameLength(w.br, uint64(hdr[1]&0x7F))
	if err != nil {
		return false, 0, nil, err
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(w.br, mask[:]); err != nil {
			return false, 0, nil, err
		}
	}
	payload := make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(w.br, payload); err != nil {
			return false, 0, nil, err
		}
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return fin, opcode, payload, nil
}

func readWSFrameLength(br *bufio.Reader, length uint64) (int, error) {
	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			return 0, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			return 0, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	if length > maxWSFrameSize {
		return 0, errors.New("websocket frame exceeds 4 MiB limit")
	}
	return int(length), nil
}
