package connector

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
	wsGUID         = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	maxWSFrameSize = 4 << 20
)

type wsConn struct {
	conn    net.Conn
	br      *bufio.Reader
	writeMu sync.Mutex
	closeMu sync.Mutex
	closed  bool
}

func dialTunnelWS(ctx context.Context, tunnelURL, bearer string) (*wsConn, error) {
	u, dialAddr, err := parseTunnelWSURL(tunnelURL)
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
	br, err := performWSUpgrade(conn, u, bearer)
	if err != nil {
		return nil, closeConnOnErr(conn, err)
	}
	if clearErr := conn.SetDeadline(time.Time{}); clearErr != nil {
		return nil, closeConnOnErr(conn, clearErr)
	}
	return &wsConn{conn: conn, br: br}, nil
}

func closeConnOnErr(conn net.Conn, cause error) error {
	if cErr := conn.Close(); cErr != nil {
		slog.Debug("connector ws close failed", "err", cErr)
	}
	return cause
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

func parseTunnelWSURL(tunnelURL string) (*url.URL, string, error) {
	u, err := url.Parse(strings.TrimSpace(tunnelURL))
	if err != nil || (u.Scheme != "ws" && u.Scheme != "wss") || u.Hostname() == "" {
		return nil, "", errors.New("invalid connector tunnel URL")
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

func performWSUpgrade(conn net.Conn, u *url.URL, bearer string) (*bufio.Reader, error) {
	keyBytes := make([]byte, 16)
	if _, err := rand.Read(keyBytes); err != nil {
		return nil, err
	}
	wsKey := base64.StdEncoding.EncodeToString(keyBytes)
	path := u.RequestURI()
	if path == "" {
		path = "/"
	}
	reqStr := fmt.Sprintf(
		"GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nAuthorization: Bearer %s\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n",
		path, u.Host, strings.TrimSpace(bearer), wsKey,
	)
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

func computeWSAccept(key string) string {
	h := sha1.New()
	if _, err := h.Write([]byte(strings.TrimSpace(key) + wsGUID)); err != nil {
		return ""
	}
	return base64.StdEncoding.EncodeToString(h.Sum(nil))
}

func (w *wsConn) Close() error {
	w.closeMu.Lock()
	if w.closed {
		w.closeMu.Unlock()
		return nil
	}
	w.closed = true
	w.closeMu.Unlock()

	w.writeMu.Lock()
	writeErr := w.writeControlLocked(0x8, nil)
	w.writeMu.Unlock()
	closeErr := w.conn.Close()
	if closeErr != nil {
		return closeErr
	}
	return writeErr
}

func (w *wsConn) WriteText(ctx context.Context, payload []byte) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	w.writeMu.Lock()
	defer w.writeMu.Unlock()
	if dl, ok := ctx.Deadline(); ok {
		if err := w.conn.SetWriteDeadline(dl); err != nil {
			return err
		}
		defer func() { _ = w.conn.SetWriteDeadline(time.Time{}) }()
	}
	return w.writeFrameLocked(0x1, payload)
}

func (w *wsConn) ReadText(ctx context.Context) ([]byte, error) {
	var msgBuf bytes.Buffer
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		fin, opcode, payload, err := w.readNextFrame(ctx)
		if err != nil {
			return nil, err
		}
		if opcode == 0x8 {
			return nil, io.EOF
		}
		if opcode == 0x9 {
			if pongErr := w.writePong(payload); pongErr != nil {
				return nil, pongErr
			}
			continue
		}
		if opcode != 0x1 && opcode != 0x2 && opcode != 0x0 {
			continue
		}
		if msgBuf.Len()+len(payload) > maxWSFrameSize {
			return nil, errors.New("websocket message exceeds limit")
		}
		msgBuf.Write(payload)
		if fin {
			return msgBuf.Bytes(), nil
		}
	}
}

func (w *wsConn) readNextFrame(ctx context.Context) (bool, byte, []byte, error) {
	if dl, ok := ctx.Deadline(); ok {
		if err := w.conn.SetReadDeadline(dl); err != nil {
			return false, 0, nil, err
		}
		defer func() { _ = w.conn.SetReadDeadline(time.Time{}) }()
	}
	return w.readFrame()
}

func (w *wsConn) writePong(payload []byte) error {
	w.writeMu.Lock()
	defer w.writeMu.Unlock()
	return w.writeControlLocked(0xA, payload)
}

func (w *wsConn) writeControlLocked(opcode byte, payload []byte) error {
	if len(payload) > 125 {
		payload = payload[:125]
	}
	return w.writeFrameLocked(opcode, payload)
}

func (w *wsConn) writeFrameLocked(opcode byte, payload []byte) error {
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

func (w *wsConn) readFrame() (bool, byte, []byte, error) {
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
