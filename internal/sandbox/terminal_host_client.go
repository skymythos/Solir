package sandbox

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	EnvTerminalHostBin       = "SOLIR_TERMINAL_HOST_BIN"
	terminalHostBinaryName   = "solir-terminal-host"
	terminalHostDialTimeout  = 250 * time.Millisecond
	terminalHostStartTimeout = 2 * time.Second
	terminalHostPollInterval = 20 * time.Millisecond
	terminalHostMaxLineBytes = 8 * 1024 * 1024
)

var ErrTerminalHostUnavailable = errors.New("solir-terminal-host sidecar unavailable")

type TerminalHostClient struct {
	socketPath string
	binPath    string
	mu         sync.Mutex
	active     atomic.Bool
}

func ResolveTerminalHostBinary() string {
	return resolveSidecarBinary(EnvTerminalHostBin, terminalHostBinaryName)
}

func resolveSidecarBinary(envKey, binaryName string) string {
	if fromEnv := strings.TrimSpace(os.Getenv(envKey)); fromEnv != "" {
		if isExecutableFile(fromEnv) {
			return fromEnv
		}
		return ""
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	sibling := filepath.Join(filepath.Dir(exe), binaryName)
	if isExecutableFile(sibling) {
		return sibling
	}
	return ""
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	return info.Mode().Perm()&0o111 != 0
}

func NewTerminalHostClient(socketPath string) *TerminalHostClient {
	return NewTerminalHostClientWithBinary(socketPath, ResolveTerminalHostBinary())
}

func NewTerminalHostClientWithBinary(socketPath, binPath string) *TerminalHostClient {
	cleanBin := strings.TrimSpace(binPath)
	if cleanBin != "" && !isExecutableFile(cleanBin) {
		cleanBin = ""
	}
	return &TerminalHostClient{
		socketPath: strings.TrimSpace(socketPath),
		binPath:    cleanBin,
	}
}

func (c *TerminalHostClient) SocketPath() string {
	if c == nil {
		return ""
	}
	return c.socketPath
}

func (c *TerminalHostClient) IsActive() bool {
	return c != nil && c.active.Load()
}

func (c *TerminalHostClient) EnsureRunning(ctx context.Context) error {
	if c == nil || c.socketPath == "" {
		return ErrTerminalHostUnavailable
	}
	if ctx == nil {
		ctx = context.Background()
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	if err := c.pingLocked(ctx); err == nil {
		c.active.Store(true)
		return nil
	}
	if c.binPath == "" {
		c.active.Store(false)
		return ErrTerminalHostUnavailable
	}
	if err := launchDetachedTerminalHost(c.binPath, c.socketPath); err != nil {
		c.active.Store(false)
		return err
	}
	if err := c.waitUntilReady(ctx); err != nil {
		c.active.Store(false)
		return err
	}
	c.active.Store(true)
	return nil
}

func launchDetachedTerminalHost(binPath, socketPath string) error {
	if dir := filepath.Dir(socketPath); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("create terminal host socket dir: %w", err)
		}
	}
	cmd := exec.Command(binPath, "--socket", socketPath)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start solir-terminal-host: %w", err)
	}
	if cmd.Process != nil {
		if err := cmd.Process.Release(); err != nil {
			slog.Debug("release solir-terminal-host process", "err", err)
		}
	}
	return nil
}

func (c *TerminalHostClient) waitUntilReady(ctx context.Context) error {
	timer := time.NewTimer(terminalHostStartTimeout)
	defer timer.Stop()
	ticker := time.NewTicker(terminalHostPollInterval)
	defer ticker.Stop()

	for {
		if err := c.pingLocked(ctx); err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
			return fmt.Errorf("%w: startup timed out", ErrTerminalHostUnavailable)
		case <-ticker.C:
		}
	}
}

func (c *TerminalHostClient) Ping(ctx context.Context) error {
	if c == nil || c.socketPath == "" {
		return ErrTerminalHostUnavailable
	}
	if ctx == nil {
		ctx = context.Background()
	}
	err := c.pingLocked(ctx)
	c.active.Store(err == nil)
	return err
}

func (c *TerminalHostClient) pingLocked(ctx context.Context) error {
	reply, err := c.roundTrip(ctx, "PING")
	if err != nil {
		return err
	}
	if reply != "PONG" {
		return fmt.Errorf("unexpected terminal host ping reply %q", reply)
	}
	return nil
}

func (c *TerminalHostClient) PutChunk(ctx context.Context, sessionID string, chunk []byte) error {
	if c == nil || c.socketPath == "" || len(chunk) == 0 {
		return nil
	}
	sid, err := sanitizeTerminalHostSessionID(sessionID)
	if err != nil {
		return err
	}
	encoded := base64.StdEncoding.EncodeToString(chunk)
	reply, err := c.roundTrip(ctx, "PUT "+sid+" "+encoded)
	if err != nil {
		return err
	}
	if !strings.HasPrefix(reply, "OK") {
		return fmt.Errorf("unexpected terminal host put reply %q", reply)
	}
	c.active.Store(true)
	return nil
}

func (c *TerminalHostClient) ReadScrollback(ctx context.Context, sessionID string) ([]byte, error) {
	if c == nil || c.socketPath == "" {
		return nil, ErrTerminalHostUnavailable
	}
	sid, err := sanitizeTerminalHostSessionID(sessionID)
	if err != nil {
		return nil, err
	}
	reply, err := c.roundTrip(ctx, "READ "+sid)
	if err != nil {
		return nil, err
	}
	if !strings.HasPrefix(reply, "DATA ") {
		return nil, fmt.Errorf("unexpected terminal host read reply %q", reply)
	}
	payload := strings.TrimPrefix(reply, "DATA ")
	if payload == "" {
		return nil, nil
	}
	decoded, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		return nil, fmt.Errorf("decode terminal host scrollback: %w", err)
	}
	c.active.Store(true)
	return decoded, nil
}

func (c *TerminalHostClient) ListSessions(ctx context.Context) ([]string, error) {
	if c == nil || c.socketPath == "" {
		return nil, ErrTerminalHostUnavailable
	}
	reply, err := c.roundTrip(ctx, "LIST")
	if err != nil {
		return nil, err
	}
	if !strings.HasPrefix(reply, "SESSIONS ") {
		return nil, fmt.Errorf("unexpected terminal host list reply %q", reply)
	}
	raw := strings.TrimSpace(strings.TrimPrefix(reply, "SESSIONS "))
	if raw == "" {
		return nil, nil
	}
	c.active.Store(true)
	return strings.Split(raw, ","), nil
}

func (c *TerminalHostClient) DeleteSession(ctx context.Context, sessionID string) error {
	if c == nil || c.socketPath == "" {
		return nil
	}
	sid, err := sanitizeTerminalHostSessionID(sessionID)
	if err != nil {
		return err
	}
	reply, err := c.roundTrip(ctx, "DELETE "+sid)
	if err != nil {
		return err
	}
	if reply != "OK" {
		return fmt.Errorf("unexpected terminal host delete reply %q", reply)
	}
	return nil
}

func (c *TerminalHostClient) Shutdown(ctx context.Context) error {
	if c == nil || c.socketPath == "" {
		return nil
	}
	reply, err := c.roundTrip(ctx, "SHUTDOWN")
	c.active.Store(false)
	if err != nil {
		return err
	}
	if reply != "OK" {
		return fmt.Errorf("unexpected terminal host shutdown reply %q", reply)
	}
	return nil
}

func (c *TerminalHostClient) roundTrip(ctx context.Context, cmd string) (string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	dialer := net.Dialer{Timeout: terminalHostDialTimeout}
	conn, err := dialer.DialContext(ctx, "unix", c.socketPath)
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrTerminalHostUnavailable, err)
	}
	defer func() { _ = conn.Close() }()

	deadline := time.Now().Add(terminalHostDialTimeout)
	if ctxDeadline, ok := ctx.Deadline(); ok && ctxDeadline.Before(deadline) {
		deadline = ctxDeadline
	}
	if err := conn.SetDeadline(deadline); err != nil {
		return "", err
	}
	if _, err := io.WriteString(conn, cmd+"\n"); err != nil {
		return "", err
	}
	reader := bufio.NewReader(io.LimitReader(conn, terminalHostMaxLineBytes))
	line, err := reader.ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	reply := strings.TrimRight(line, "\r\n")
	if reply == "" {
		return "", errors.New("empty reply from solir-terminal-host")
	}
	if strings.HasPrefix(reply, "ERR ") {
		return "", errors.New(strings.TrimPrefix(reply, "ERR "))
	}
	return reply, nil
}

func sanitizeTerminalHostSessionID(raw string) (string, error) {
	sid := strings.TrimSpace(raw)
	if sid == "" || strings.ContainsAny(sid, " \t\r\n\x00/\\") || strings.Contains(sid, "..") {
		return "", errors.New("invalid terminal host session_id")
	}
	return sid, nil
}
