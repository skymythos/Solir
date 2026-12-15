package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/clef"
	"github.com/SkyMythos-ai/skybot/internal/computeruse"
	"github.com/SkyMythos-ai/skybot/internal/daemon"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/store"
	"github.com/SkyMythos-ai/skybot/internal/supervisor"
)

const daemonVersion = "v2.0.0-clef"

type computerUseControlPayload struct {
	Active       bool   `json:"active"`
	SocketPath   string `json:"socketPath"`
	BinaryPath   string `json:"binaryPath"`
	HostBundleID string `json:"hostBundleId"`
}

type stdinHandshake struct {
	BootSecret   string                     `json:"bootSecret"`
	DevicePubKey string                     `json:"devicePubKey"`
	HostName     string                     `json:"hostName"`
	Secrets      map[string]string          `json:"secrets,omitempty"`
	ComputerUse  *computerUseControlPayload `json:"computerUse,omitempty"`
}

type parentControlMessage struct {
	Op          string                     `json:"op"`
	Set         map[string]string          `json:"set,omitempty"`
	Delete      []string                   `json:"delete,omitempty"`
	ComputerUse *computerUseControlPayload `json:"computerUse,omitempty"`
}

type readyBanner struct {
	Ready        bool   `json:"ready"`
	Socket       string `json:"socket"`
	Epoch        int64  `json:"epoch"`
	DaemonPubKey string `json:"daemonPubKey"`
}

// solird is the single zero-TCP-port local Clef control-plane daemon for Solir (INV-03).
func main() {
	if len(os.Args) > 1 && os.Args[1] == "coordinator-mcp" {
		if err := runCoordinatorMCP(os.Args[2:], os.Stdin, os.Stdout); err != nil {
			fmt.Fprintf(os.Stderr, "solird coordinator-mcp: %v\n", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "coordinator-call" {
		if err := runCoordinatorCall(os.Args[2:], os.Stdin, os.Stdout); err != nil {
			fmt.Fprintf(os.Stderr, "solird coordinator-call: %v\n", err)
			os.Exit(1)
		}
		return
	}

	socketPath := flag.String("socket", "", "Unix domain socket path (0600, defaults to <SOLIR_HOME>/run/solird.sock)")
	handshakeStdin := flag.Bool("handshake-stdin", false, "Read bootstrap secret on stdin and exit when parent closes stdin")
	showVersion := flag.Bool("version", false, "Show solird version")
	flag.Parse()

	if *showVersion {
		fmt.Printf("solird %s (Stave x Clef zero-port local control plane)\n", daemonVersion)
		return
	}

	if err := runDaemon(*socketPath, *handshakeStdin, os.Stdin, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "solird: %v\n", err)
		os.Exit(1)
	}
}

func runDaemon(socketPath string, useHandshake bool, stdin io.Reader, stdout io.Writer) error {
	home, err := store.ResolveHome()
	if err != nil {
		return fmt.Errorf("resolve home: %w", err)
	}
	socketPath = strings.TrimSpace(socketPath)
	if socketPath == "" {
		socketPath = filepath.Join(home, "run", "solird.sock")
	}
	lock, err := daemon.AcquireInstanceLock(home, socketPath)
	if err != nil {
		return fmt.Errorf("acquire daemon instance lock: %w", err)
	}
	defer func() { _ = lock.Release() }()
	st, err := store.Open(home)
	if err != nil {
		return fmt.Errorf("open store: %w", err)
	}
	eng := supervisor.NewEngine(st, nil, nil)
	rt, err := daemon.Open(eng)
	if err != nil {
		return fmt.Errorf("open daemon runtime: %w", err)
	}
	defer func() { _ = rt.Close() }()
	rt.Gateway().StartBackgroundSchedulers()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go runInstanceLockHeartbeat(ctx, lock)

	var hs stdinHandshake
	if useHandshake {
		var hsErr error
		hs, hsErr = applyStdinHandshake(stdin, rt, cancel)
		if hsErr != nil {
			return hsErr
		}
	}

	errCh := make(chan error, 1)
	if err := startUnixSocketListener(ctx, socketPath, hs, rt.Gateway(), errCh); err != nil {
		return err
	}
	defer func() { _ = os.Remove(socketPath) }()

	var stdoutMu sync.Mutex
	if useHandshake {
		rt.Gateway().SetPersistHostSecrets(func(setMap map[string]string, deleteKeys []string) {
			emitPersistSecrets(&stdoutMu, stdout, setMap, deleteKeys)
		})
		migrateLegacyMaasKeys(home, rt.Gateway())
	}
	stdoutMu.Lock()
	emitReadyBanner(stdout, socketPath, rt)
	stdoutMu.Unlock()
	return awaitShutdown(ctx, cancel, errCh)
}

func migrateLegacyMaasKeys(solirHome string, gw *clef.Gateway) {
	if gw == nil || strings.TrimSpace(solirHome) == "" {
		return
	}
	legacyPath := filepath.Join(solirHome, "meta", "maas_keys.json")
	raw, err := os.ReadFile(legacyPath)
	if err != nil {
		return
	}
	var legacy map[string]string
	if err := json.Unmarshal(raw, &legacy); err != nil {
		return
	}
	existing := gw.RuntimeSecrets()
	setMap := make(map[string]string, len(legacy))
	for rawID, rawKey := range legacy {
		pid := strings.TrimSpace(rawID)
		key := strings.TrimSpace(rawKey)
		if pid == "" || key == "" {
			continue
		}
		secretKey := clef.MaasSecretKey(pid)
		if existing[secretKey] == "" {
			setMap[secretKey] = key
		}
	}
	if len(setMap) > 0 {
		gw.PersistHostSecrets(setMap, nil)
	}
	if rmErr := os.Remove(legacyPath); rmErr != nil && !os.IsNotExist(rmErr) {
		fmt.Fprintf(os.Stderr, "solird migrate legacy maas keys remove %s: %v\n", legacyPath, rmErr)
	}
}

func applyStdinHandshake(stdin io.Reader, rt *daemon.Runtime, cancel context.CancelFunc) (stdinHandshake, error) {
	hs, err := readHandshakeAndWatchParent(stdin, rt.Gateway(), cancel)
	if err != nil {
		return stdinHandshake{}, err
	}
	if hs.DevicePubKey != "" && rt.Trust() != nil {
		if regErr := rt.Trust().RegisterTrustedDeviceKey(hs.DevicePubKey, hs.HostName); regErr != nil {
			return stdinHandshake{}, fmt.Errorf("register host device key: %w", regErr)
		}
	}
	if len(hs.Secrets) > 0 {
		rt.Gateway().ApplyHostSecrets(hs.Secrets, nil)
	}
	if hs.ComputerUse != nil {
		rt.Gateway().ApplyHostComputerUse(toComputerUseEndpoint(hs.ComputerUse))
	}
	return hs, nil
}

func readHandshakeAndWatchParent(stdin io.Reader, gw *clef.Gateway, cancel context.CancelFunc) (stdinHandshake, error) {
	reader := bufio.NewReader(stdin)
	line, err := reader.ReadBytes('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return stdinHandshake{}, fmt.Errorf("read stdin handshake: %w", err)
	}
	var hs stdinHandshake
	if trimmed := strings.TrimSpace(string(line)); trimmed != "" {
		if err := json.Unmarshal([]byte(trimmed), &hs); err != nil {
			return stdinHandshake{}, fmt.Errorf("parse stdin handshake: %w", err)
		}
	}
	// ExitWithParent + private NDJSON control channel (secrets.sync) exclusively from Native Host.
	go watchParentControlStream(reader, gw, cancel)
	return hs, nil
}

func watchParentControlStream(reader *bufio.Reader, gw *clef.Gateway, cancel context.CancelFunc) {
	defer cancel()
	for {
		line, err := reader.ReadBytes('\n')
		trimmed := strings.TrimSpace(string(line))
		if trimmed != "" && gw != nil {
			var msg parentControlMessage
			if uErr := json.Unmarshal([]byte(trimmed), &msg); uErr == nil {
				applyParentControlMessage(gw, msg)
			}
		}
		if err != nil {
			return
		}
	}
}

func applyParentControlMessage(gw *clef.Gateway, msg parentControlMessage) {
	switch msg.Op {
	case "secrets.sync":
		gw.ApplyHostSecrets(msg.Set, msg.Delete)
	case "computer_use.sync":
		if msg.ComputerUse != nil {
			gw.ApplyHostComputerUse(toComputerUseEndpoint(msg.ComputerUse))
		}
	case "system.wake":
		gw.NotifySystemWake()
	}
}

func toComputerUseEndpoint(p *computerUseControlPayload) computeruse.Endpoint {
	if p == nil {
		return computeruse.Endpoint{}
	}
	return computeruse.Endpoint{
		Active:         p.Active,
		SocketPath:     p.SocketPath,
		BinaryPath:     p.BinaryPath,
		HostBundleID:   p.HostBundleID,
		PermissionMode: "standard",
	}
}

func startUnixSocketListener(
	ctx context.Context,
	socketPath string,
	hs stdinHandshake,
	gw *clef.Gateway,
	errCh chan<- error,
) error {
	if err := os.MkdirAll(filepath.Dir(socketPath), 0o700); err != nil {
		return err
	}
	_ = os.Remove(socketPath)
	ln, err := net.Listen("unix", socketPath)
	if err != nil {
		return fmt.Errorf("listen unix %s: %w", socketPath, err)
	}
	if err := os.Chmod(socketPath, 0o600); err != nil {
		_ = ln.Close()
		return err
	}
	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()
	go acceptUnixConnections(ctx, ln, hs, gw, errCh)
	return nil
}

func acceptUnixConnections(ctx context.Context, ln net.Listener, hs stdinHandshake, gw *clef.Gateway, errCh chan<- error) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return
			}
			errCh <- err
			return
		}
		go serveUnixConn(ctx, conn, hs, gw)
	}
}

func serveUnixConn(ctx context.Context, conn net.Conn, hs stdinHandshake, gw *clef.Gateway) {
	defer func() { _ = conn.Close() }()
	reader := bufio.NewReader(conn)
	if hs.BootSecret != "" {
		line, err := reader.ReadString('\n')
		if err != nil || subtle.ConstantTimeCompare([]byte(strings.TrimSpace(line)), []byte(hs.BootSecret)) != 1 {
			return
		}
	}
	rw := struct {
		io.Reader
		io.Writer
	}{Reader: reader, Writer: conn}
	_ = gw.ServeStream(ctx, rw, clef.PeerContext{
		Principal:       auth.Principal{Kind: "local", Name: "Desktop Host"},
		DevicePubKeyHex: hs.DevicePubKey,
		Transport:       "unix-socket",
	})
}

func runInstanceLockHeartbeat(ctx context.Context, lock *daemon.InstanceLock) {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := lock.RefreshHeartbeat(); err != nil {
				return
			}
		}
	}
}

func emitReadyBanner(stdout io.Writer, socketPath string, rt *daemon.Runtime) {
	banner := readyBanner{
		Ready:        true,
		Socket:       socketPath,
		Epoch:        rt.Bus().PublicationEpoch(),
		DaemonPubKey: rt.Trust().DaemonPublicKeyHex(),
	}
	raw, _ := json.Marshal(banner)
	_, _ = fmt.Fprintln(stdout, string(raw))
}

func emitPersistSecrets(mu *sync.Mutex, stdout io.Writer, setMap map[string]string, deleteKeys []string) {
	if stdout == nil || (len(setMap) == 0 && len(deleteKeys) == 0) {
		return
	}
	msg := parentControlMessage{
		Op:     "secrets.persist",
		Set:    setMap,
		Delete: deleteKeys,
	}
	raw, err := json.Marshal(msg)
	if err != nil {
		return
	}
	mu.Lock()
	_, _ = fmt.Fprintln(stdout, string(raw))
	mu.Unlock()
}

func awaitShutdown(ctx context.Context, cancel context.CancelFunc, errCh <-chan error) error {
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	defer signal.Stop(sigCh)
	select {
	case err := <-errCh:
		cancel()
		return err
	case <-sigCh:
		cancel()
		return nil
	case <-ctx.Done():
		return nil
	}
}

func resolveCoordinatorSocketFlag(explicit string) (string, error) {
	sock := strings.TrimSpace(explicit)
	if sock == "" {
		sock = strings.TrimSpace(os.Getenv("SOLIR_COORDINATOR_SOCKET"))
	}
	if sock == "" {
		return "", errors.New("coordinator --socket or SOLIR_COORDINATOR_SOCKET is required")
	}
	return sock, nil
}

func runCoordinatorMCP(args []string, stdin io.Reader, stdout io.Writer) error {
	fs := flag.NewFlagSet("coordinator-mcp", flag.ContinueOnError)
	socketPath := fs.String("socket", "", "Unix domain socket path for coordinator bridge")
	projectID := fs.String("project-id", "", "Solir project ID")
	sessionID := fs.String("session-id", "", "Parent main session ID")
	bridgeToken := fs.String("bridge-token", "", "Bearer token (defaults to SOLIR_COORDINATOR_TOKEN env)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	sock, err := resolveCoordinatorSocketFlag(*socketPath)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	return projects.RunCoordinatorMCPServerWithConfig(ctx, projects.CoordinatorMCPConfig{
		SocketPath: sock,
		Token:      *bridgeToken,
		ProjectID:  *projectID,
		SessionID:  *sessionID,
	}, stdin, stdout)
}

func readToolJSONInput(raw string, stdin io.Reader) ([]byte, error) {
	if raw == "-" {
		return io.ReadAll(io.LimitReader(stdin, 1<<20))
	}
	return []byte(raw), nil
}

func runCoordinatorCall(args []string, stdin io.Reader, stdout io.Writer) error {
	fs := flag.NewFlagSet("coordinator-call", flag.ContinueOnError)
	socketPath := fs.String("socket", "", "Unix domain socket path for coordinator bridge")
	projectID := fs.String("project-id", "", "Solir project ID")
	sessionID := fs.String("session-id", "", "Parent main session ID")
	bridgeToken := fs.String("bridge-token", "", "Bearer token (defaults to SOLIR_COORDINATOR_TOKEN env)")
	toolName := fs.String("tool", "", "Coordinator tool name")
	inputRaw := fs.String("input", "{}", "JSON arguments or '-' for stdin")
	if err := fs.Parse(args); err != nil {
		return err
	}
	sock, err := resolveCoordinatorSocketFlag(*socketPath)
	if err != nil {
		return err
	}
	inputBytes, err := readToolJSONInput(*inputRaw, stdin)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	return projects.InvokeCoordinatorTool(ctx, projects.CoordinatorMCPConfig{
		SocketPath: sock,
		Token:      *bridgeToken,
		ProjectID:  *projectID,
		SessionID:  *sessionID,
	}, *toolName, inputBytes, stdout)
}
