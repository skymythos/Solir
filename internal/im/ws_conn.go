package im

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
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	wsGUID                    = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	defaultMaxWSFrameSize     = 4 << 20
	maxAllowedWSFrameSize     = 16 << 20
	defaultWSDialTimeout      = 15 * time.Second
	defaultWSHandshakeTimeout = 10 * time.Second
	wsCloseWriteTimeout       = 500 * time.Millisecond

	WSOpcodeContinuation byte = 0x0
	WSOpcodeText         byte = 0x1
	WSOpcodeBinary       byte = 0x2
	WSOpcodeClose        byte = 0x8
	WSOpcodePing         byte = 0x9
	WSOpcodePong         byte = 0xA
)

type WSDialConfig struct {
	AllowTestLoopback bool
	TLSConfig         *tls.Config
	DialTimeout       time.Duration
	HandshakeTimeout  time.Duration
	MaxFrameSize      int
}

type WSConn struct {
	conn         net.Conn
	br           *bufio.Reader
	maxFrameSize int
	writeMu      sync.Mutex
	closeMu      sync.Mutex
	closed       bool
}

func DialWS(ctx context.Context, rawURL string, headers http.Header, dialCfg WSDialConfig) (*WSConn, error) {
	u, host, port, err := parseWSURL(rawURL, dialCfg.AllowTestLoopback)
	if err != nil {
		return nil, err
	}
	conn, err := dialWSNetworkConn(ctx, u, host, port, dialCfg)
	if err != nil {
		return nil, err
	}
	handshakeTimeout := dialCfg.HandshakeTimeout
	if handshakeTimeout <= 0 {
		handshakeTimeout = defaultWSHandshakeTimeout
	}
	br, err := performWSHandshake(ctx, conn, u, headers, handshakeTimeout)
	if err != nil {
		return nil, closeWSConnOnErr(conn, err)
	}
	maxSize := dialCfg.MaxFrameSize
	if maxSize <= 0 || maxSize > maxAllowedWSFrameSize {
		maxSize = defaultMaxWSFrameSize
	}
	return &WSConn{
		conn:         conn,
		br:           br,
		maxFrameSize: maxSize,
	}, nil
}

func parseWSURL(rawURL string, allowLoopback bool) (*url.URL, string, string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, "", "", errors.New("websocket url is required")
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return nil, "", "", fmt.Errorf("invalid websocket url: %w", err)
	}
	if u.Scheme != "wss" && (u.Scheme != "ws" || !allowLoopback) {
		return nil, "", "", errors.New("outbound websocket requires wss:// scheme")
	}
	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return nil, "", "", errors.New("websocket url host is required")
	}
	if !allowLoopback {
		checkCopy := *u
		checkCopy.Scheme = "https"
		if err := sandbox.ValidatePublicURL(checkCopy.String()); err != nil {
			return nil, "", "", err
		}
	}
	return u, host, resolveWSPort(u), nil
}

func resolveWSPort(u *url.URL) string {
	if port := strings.TrimSpace(u.Port()); port != "" {
		return port
	}
	if u.Scheme == "wss" {
		return "443"
	}
	return "80"
}

func dialWSNetworkConn(ctx context.Context, u *url.URL, host, port string, cfg WSDialConfig) (net.Conn, error) {
	dialTimeout := cfg.DialTimeout
	if dialTimeout <= 0 {
		dialTimeout = defaultWSDialTimeout
	}
	dialAddr := net.JoinHostPort(host, port)
	if !cfg.AllowTestLoopback {
		safeAddr, err := resolvePublicDialAddr(ctx, host, port)
		if err != nil {
			return nil, err
		}
		dialAddr = safeAddr
	}
	dialer := &net.Dialer{Timeout: dialTimeout}
	if u.Scheme == "wss" {
		tlsDialer := &tls.Dialer{
			NetDialer: dialer,
			Config:    cloneWSTLSConfig(cfg.TLSConfig, host),
		}
		return tlsDialer.DialContext(ctx, "tcp", dialAddr)
	}
	return dialer.DialContext(ctx, "tcp", dialAddr)
}

func resolvePublicDialAddr(ctx context.Context, host, port string) (string, error) {
	if err := sandbox.ValidatePublicHost(host); err != nil {
		return "", err
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return "", err
	}
	if len(ips) == 0 {
		return "", fmt.Errorf("host %s resolved no IP addresses", host)
	}
	for _, ip := range ips {
		if err := sandbox.ValidatePublicIP(ip); err != nil {
			return "", err
		}
	}
	return net.JoinHostPort(ips[0].String(), port), nil
}

func cloneWSTLSConfig(base *tls.Config, serverName string) *tls.Config {
	if base == nil {
		return &tls.Config{
			ServerName: serverName,
			MinVersion: tls.VersionTLS12,
		}
	}
	cloned := base.Clone()
	if cloned.ServerName == "" {
		cloned.ServerName = serverName
	}
	if cloned.MinVersion == 0 {
		cloned.MinVersion = tls.VersionTLS12
	}
	return cloned
}

func performWSHandshake(
	ctx context.Context,
	conn net.Conn,
	u *url.URL,
	headers http.Header,
	timeout time.Duration,
) (*bufio.Reader, error) {
	deadline := time.Now().Add(timeout)
	if ctxDeadline, ok := ctx.Deadline(); ok && ctxDeadline.Before(deadline) {
		deadline = ctxDeadline
	}
	if err := conn.SetDeadline(deadline); err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() {
		if err := conn.SetDeadline(time.Now()); err != nil {
			slog.Debug("im ws handshake cancel deadline", "err", err)
		}
	})
	defer stop()

	wsKey, err := generateWSKey()
	if err != nil {
		return nil, err
	}
	reqText := buildWSUpgradeRequest(u, headers, wsKey)
	if _, err := io.WriteString(conn, reqText); err != nil {
		return nil, err
	}
	br := bufio.NewReaderSize(conn, 64*1024)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodGet})
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	if err := validateWSHandshakeResponse(resp, wsKey); err != nil {
		return nil, err
	}
	if err := conn.SetDeadline(time.Time{}); err != nil {
		return nil, err
	}
	return br, nil
}

func generateWSKey() (string, error) {
	keyBytes := make([]byte, 16)
	if _, err := rand.Read(keyBytes); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(keyBytes), nil
}

func buildWSUpgradeRequest(u *url.URL, extra http.Header, wsKey string) string {
	reqURI := u.RequestURI()
	if reqURI == "" {
		reqURI = "/"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "GET %s HTTP/1.1\r\n", reqURI)
	fmt.Fprintf(&b, "Host: %s\r\n", u.Host)
	b.WriteString("Upgrade: websocket\r\n")
	b.WriteString("Connection: Upgrade\r\n")
	fmt.Fprintf(&b, "Sec-WebSocket-Key: %s\r\n", wsKey)
	b.WriteString("Sec-WebSocket-Version: 13\r\n")
	writeExtraWSHeaders(&b, extra)
	b.WriteString("\r\n")
	return b.String()
}

func writeExtraWSHeaders(b *strings.Builder, extra http.Header) {
	if len(extra) == 0 {
		return
	}
	keys := make([]string, 0, len(extra))
	for k := range extra {
		if isReservedWSHeader(k) {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		cleanKey := stripHeaderCRLF(k)
		if cleanKey == "" {
			continue
		}
		for _, val := range extra[k] {
			fmt.Fprintf(b, "%s: %s\r\n", cleanKey, stripHeaderCRLF(val))
		}
	}
}

func isReservedWSHeader(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "host", "upgrade", "connection", "sec-websocket-key", "sec-websocket-version":
		return true
	default:
		return false
	}
}

func stripHeaderCRLF(v string) string {
	cleaned := strings.ReplaceAll(v, "\r", "")
	return strings.TrimSpace(strings.ReplaceAll(cleaned, "\n", ""))
}

func validateWSHandshakeResponse(resp *http.Response, wsKey string) error {
	if resp.StatusCode != http.StatusSwitchingProtocols {
		return fmt.Errorf("websocket upgrade failed: HTTP %d", resp.StatusCode)
	}
	if !strings.EqualFold(strings.TrimSpace(resp.Header.Get("Upgrade")), "websocket") {
		return errors.New("websocket upgrade header missing")
	}
	if strings.TrimSpace(resp.Header.Get("Sec-WebSocket-Accept")) != computeWSAccept(wsKey) {
		return errors.New("websocket Sec-WebSocket-Accept mismatch")
	}
	return nil
}

func computeWSAccept(key string) string {
	h := sha1.New()
	if _, err := h.Write([]byte(strings.TrimSpace(key) + wsGUID)); err != nil {
		return ""
	}
	return base64.StdEncoding.EncodeToString(h.Sum(nil))
}

func closeWSConnOnErr(conn net.Conn, cause error) error {
	if err := conn.Close(); err != nil {
		slog.Debug("im ws close after error failed", "err", err)
	}
	return cause
}

func (w *WSConn) SetReadDeadline(t time.Time) error {
	return w.conn.SetReadDeadline(t)
}

func (w *WSConn) SetWriteDeadline(t time.Time) error {
	return w.conn.SetWriteDeadline(t)
}

func (w *WSConn) Close() error {
	w.closeMu.Lock()
	if w.closed {
		w.closeMu.Unlock()
		return nil
	}
	w.closed = true
	w.closeMu.Unlock()

	w.writeMu.Lock()
	if err := w.conn.SetWriteDeadline(time.Now().Add(wsCloseWriteTimeout)); err != nil {
		slog.Debug("im ws close set deadline failed", "err", err)
	}
	if err := w.writeControlLocked(WSOpcodeClose, []byte{0x03, 0xE8}); err != nil {
		slog.Debug("im ws close frame write failed", "err", err)
	}
	w.writeMu.Unlock()
	return w.conn.Close()
}

func (w *WSConn) WriteText(ctx context.Context, payload []byte) error {
	return w.WriteFrame(ctx, WSOpcodeText, payload)
}

func (w *WSConn) WriteBinary(ctx context.Context, payload []byte) error {
	return w.WriteFrame(ctx, WSOpcodeBinary, payload)
}

func (w *WSConn) WritePing(ctx context.Context, payload []byte) error {
	return w.WriteFrame(ctx, WSOpcodePing, payload)
}

func (w *WSConn) WritePong(ctx context.Context, payload []byte) error {
	return w.WriteFrame(ctx, WSOpcodePong, payload)
}

func (w *WSConn) WriteFrame(ctx context.Context, opcode byte, payload []byte) error {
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
	if opcode >= 0x8 {
		return w.writeControlLocked(opcode, payload)
	}
	return w.writeFrameLocked(opcode, payload)
}

func (w *WSConn) ReadText(ctx context.Context) ([]byte, error) {
	_, payload, err := w.ReadMessage(ctx)
	return payload, err
}

func (w *WSConn) ReadMessage(ctx context.Context) (byte, []byte, error) {
	if err := ctx.Err(); err != nil {
		return 0, nil, err
	}
	stop := context.AfterFunc(ctx, func() {
		if err := w.conn.SetReadDeadline(time.Now()); err != nil {
			slog.Debug("im ws read cancel deadline failed", "err", err)
		}
	})
	defer stop()

	var msgBuf bytes.Buffer
	var msgOpcode byte
	for {
		if err := ctx.Err(); err != nil {
			return 0, nil, err
		}
		fin, opcode, payload, err := w.readNextFrame(ctx)
		if err != nil {
			return 0, nil, err
		}
		done, ctrlErr := w.handleControlFrame(opcode, payload)
		if ctrlErr != nil {
			return 0, nil, ctrlErr
		}
		if done {
			continue
		}
		if opcode != WSOpcodeContinuation {
			msgOpcode = opcode
		}
		if msgBuf.Len()+len(payload) > w.maxFrameSize {
			return 0, nil, errors.New("websocket message exceeds max size")
		}
		msgBuf.Write(payload)
		if fin {
			return msgOpcode, msgBuf.Bytes(), nil
		}
	}
}

func (w *WSConn) handleControlFrame(opcode byte, payload []byte) (bool, error) {
	switch opcode {
	case WSOpcodeClose:
		w.writeMu.Lock()
		if err := w.writeControlLocked(WSOpcodeClose, []byte{0x03, 0xE8}); err != nil {
			slog.Debug("im ws close echo failed", "err", err)
		}
		w.writeMu.Unlock()
		return true, io.EOF
	case WSOpcodePing:
		if err := w.writePong(payload); err != nil {
			return true, err
		}
		return true, nil
	case WSOpcodePong:
		return true, nil
	case WSOpcodeText, WSOpcodeBinary, WSOpcodeContinuation:
		return false, nil
	default:
		return true, nil
	}
}

func (w *WSConn) readNextFrame(ctx context.Context) (bool, byte, []byte, error) {
	dl, ok := ctx.Deadline()
	if !ok {
		dl = time.Time{}
	}
	if err := w.conn.SetReadDeadline(dl); err != nil {
		return false, 0, nil, err
	}
	return w.readFrame()
}

func (w *WSConn) writePong(payload []byte) error {
	w.writeMu.Lock()
	defer w.writeMu.Unlock()
	return w.writeControlLocked(WSOpcodePong, payload)
}

func (w *WSConn) writeControlLocked(opcode byte, payload []byte) error {
	if len(payload) > 125 {
		payload = payload[:125]
	}
	return w.writeFrameLocked(opcode, payload)
}

func (w *WSConn) writeFrameLocked(opcode byte, payload []byte) error {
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

func (w *WSConn) readFrame() (bool, byte, []byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(w.br, hdr[:]); err != nil {
		return false, 0, nil, err
	}
	fin := (hdr[0] & 0x80) != 0
	opcode := hdr[0] & 0x0F
	masked := (hdr[1] & 0x80) != 0
	length, err := readWSFrameLength(w.br, uint64(hdr[1]&0x7F), w.maxFrameSize)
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

func readWSFrameLength(br *bufio.Reader, length uint64, maxFrameSize int) (int, error) {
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
	if length > maxAllowedWSFrameSize {
		return 0, errors.New("websocket frame exceeds limit")
	}
	frameLen := int(length)
	if frameLen > maxFrameSize {
		return 0, errors.New("websocket frame exceeds configured limit")
	}
	return frameLen, nil
}
