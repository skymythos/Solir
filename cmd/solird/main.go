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
	"github.com/SkyMythos-ai/skybot/internal/daemon"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
)

const hostInputLimit = 1 << 20

const (
	hostSecretsSync     = "secrets.sync"
	hostComputerUseSync = "computer_use.sync"
	hostSystemWake      = "system.wake"
	hostSecretsPersist  = "secrets.persist"
	hostRuntimeDrain    = "runtime.drain"
)

const lockHeartbeatInterval = 10 * time.Second

type stdinHandshake struct {
	BootSecret   string                    `json:"bootSecret"`
	DevicePubKey string                    `json:"devicePubKey"`
	HostName     string                    `json:"hostName"`
	Secrets      map[string]string         `json:"secrets,omitempty"`
	ComputerUse  *clef.ComputerUseEndpoint `json:"computerUse,omitempty"`
}

type parentControlMessage struct {
	Op          string                    `json:"op"`
	ID          uint64                    `json:"id,omitempty"`
	Set         map[string]string         `json:"set,omitempty"`
	Delete      []string                  `json:"delete,omitempty"`
	ComputerUse *clef.ComputerUseEndpoint `json:"computerUse,omitempty"`
}

type runtimeDrainReceipt struct {
	Op    string `json:"op"`
	ID    uint64 `json:"id"`
	Ready bool   `json:"ready"`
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
		fmt.Printf("solird %s (Stave x Clef zero-port local control plane)\n", daemon.Version)
		return
	}

	if err := runDaemon(*socketPath, *handshakeStdin, os.Stdin, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "solird: %v\n", err)
		os.Exit(1)
	}
}

func runDaemon(socketPath string, useHandshake bool, stdin io.Reader, stdout io.Writer) error {
	home, err := daemon.ResolveHome()
	if err != nil {
		return fmt.Errorf("resolve home: %w", err)
	}
	socketPath = strings.TrimSpace(socketPath)
	if socketPath == "" {
		socketPath = daemon.SocketPath(home)
	}
	lock, err := daemon.AcquireInstanceLock(home, socketPath)
	if err != nil {
		return fmt.Errorf("acquire daemon instance lock: %w", err)
	}
	defer func() { _ = lock.Release() }()
	rt, err := daemon.Open(home)
	if err != nil {
		return fmt.Errorf("open daemon runtime: %w", err)
	}
	defer func() { _ = rt.Close() }()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go runInstanceLockHeartbeat(ctx, lock)

	var hs stdinHandshake
	reader := bufio.NewReader(stdin)
	if useHandshake {
		var hsErr error
		hs, hsErr = applyStdinHandshake(reader, rt)
		if hsErr != nil {
			return hsErr
		}
	}

	errCh := make(chan error, 1)
	if err := startUnixSocketListener(ctx, socketPath, hs, rt.Gateway, errCh); err != nil {
		return err
	}
	defer func() { _ = os.Remove(socketPath) }()

	var stdoutMu sync.Mutex
	stdoutMu.Lock()
	if useHandshake {
		rt.SetPersistHostSecrets(func(setMap map[string]string, deleteKeys []string) {
			emitPersistSecrets(&stdoutMu, stdout, setMap, deleteKeys)
		})
	}
	emitReadyBanner(stdout, socketPath, rt)
	stdoutMu.Unlock()
	if useHandshake {
		go watchParentControlStream(reader, rt.Gateway, cancel, &stdoutMu, stdout)
	}
	return awaitShutdown(ctx, cancel, errCh)
}

func applyStdinHandshake(reader *bufio.Reader, rt *daemon.Runtime) (stdinHandshake, error) {
	hs, err := readHandshake(reader)
	if err != nil {
		return stdinHandshake{}, err
	}
	if hs.DevicePubKey != "" {
		if regErr := rt.Trust.RegisterTrustedDeviceKey(hs.DevicePubKey, hs.HostName); regErr != nil {
			return stdinHandshake{}, fmt.Errorf("register host device key: %w", regErr)
		}
	}
	if len(hs.Secrets) > 0 {
		rt.ApplyHostSecrets(hs.Secrets, nil)
	}
	if hs.ComputerUse != nil {
		rt.ApplyHostComputerUse(*hs.ComputerUse)
	}
	return hs, nil
}

func readHandshake(reader *bufio.Reader) (stdinHandshake, error) {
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
	return hs, nil
}

func watchParentControlStream(reader *bufio.Reader, gw *clef.Gateway, cancel context.CancelFunc, mu *sync.Mutex, stdout io.Writer) {
	defer cancel()
	for {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			return
		}
		var msg parentControlMessage
		if json.Unmarshal(line, &msg) != nil {
			continue
		}
		if msg.Op != hostRuntimeDrain {
			applyParentControlMessage(gw, msg)
			continue
		}
		if msg.ID == 0 {
			continue
		}
		receipt := runtimeDrainReceipt{Op: hostRuntimeDrain, ID: msg.ID, Ready: gw.TryDrainRuntime()}
		mu.Lock()
		writeErr := json.NewEncoder(stdout).Encode(receipt)
		mu.Unlock()
		if writeErr != nil {
			fmt.Fprintf(os.Stderr, "solird: runtime drain receipt: %v\n", writeErr)
		}
	}
}

func applyParentControlMessage(gw *clef.Gateway, msg parentControlMessage) {
	switch msg.Op {
	case hostSecretsSync:
		gw.ApplyHostSecrets(msg.Set, msg.Delete)
	case hostComputerUseSync:
		if msg.ComputerUse != nil {
			gw.ApplyHostComputerUse(*msg.ComputerUse)
		}
	case hostSystemWake:
		gw.NotifySystemWake()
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
	ticker := time.NewTicker(lockHeartbeatInterval)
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
		Epoch:        rt.Bus.PublicationEpoch(),
		DaemonPubKey: rt.Trust.DaemonPublicKeyHex(),
	}
	raw, _ := json.Marshal(banner)
	_, _ = fmt.Fprintln(stdout, string(raw))
}

func emitPersistSecrets(mu *sync.Mutex, stdout io.Writer, setMap map[string]string, deleteKeys []string) {
	if stdout == nil || (len(setMap) == 0 && len(deleteKeys) == 0) {
		return
	}
	msg := parentControlMessage{
		Op:     hostSecretsPersist,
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

func coordinatorFlags(fs *flag.FlagSet) *mcp.Config {
	cfg := new(mcp.Config)
	fs.StringVar(&cfg.SocketPath, "socket", "", "Coordinator Unix socket")
	fs.StringVar(&cfg.ProjectID, "project-id", "", "Solir project ID")
	fs.StringVar(&cfg.SessionID, "session-id", "", "Parent session ID")
	fs.StringVar(&cfg.Token, "bridge-token", "", "Coordinator token")
	return cfg
}

func runCoordinatorMCP(args []string, stdin io.Reader, stdout io.Writer) error {
	fs := flag.NewFlagSet("coordinator-mcp", flag.ContinueOnError)
	cfg := coordinatorFlags(fs)
	if err := fs.Parse(args); err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	return mcp.Serve(ctx, *cfg, stdin, stdout)
}

func readToolJSONInput(raw string, stdin io.Reader) ([]byte, error) {
	if raw == "-" {
		return io.ReadAll(io.LimitReader(stdin, hostInputLimit))
	}
	return []byte(raw), nil
}

func runCoordinatorCall(args []string, stdin io.Reader, stdout io.Writer) error {
	fs := flag.NewFlagSet("coordinator-call", flag.ContinueOnError)
	cfg := coordinatorFlags(fs)
	toolName := fs.String("tool", "", "Coordinator tool name")
	inputRaw := fs.String("input", "{}", "JSON arguments or '-' for stdin")
	if err := fs.Parse(args); err != nil {
		return err
	}
	inputBytes, err := readToolJSONInput(*inputRaw, stdin)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	return mcp.InvokeTool(ctx, *cfg, *toolName, inputBytes, stdout)
}
