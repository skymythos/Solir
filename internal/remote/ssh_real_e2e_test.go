package remote

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestManagerRealOpenSSHTunnelAndStrictHostKeyVerification(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("real sandboxed OpenSSH E2E targets macOS")
	}
	if _, err := os.Stat("/usr/sbin/sshd"); err != nil {
		t.Skip("/usr/sbin/sshd unavailable")
	}
	if _, err := os.Stat(DefaultSSHBinary); err != nil {
		t.Skip("/usr/bin/ssh unavailable")
	}
	curUser, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}

	sshEnv := startEphemeralOpenSSHD(t)
	defer sshEnv.stop()

	remoteSock := filepath.Join(sshEnv.baseDir, "remote-solird.sock")
	stopEcho := startUnixEchoServer(t, remoteSock)
	defer stopEcho()

	fakeHome := filepath.Join(sshEnv.baseDir, "home")
	sshDir := filepath.Join(fakeHome, ".ssh")
	if err := os.MkdirAll(sshDir, 0o700); err != nil {
		t.Fatal(err)
	}
	clientKeyPath := filepath.Join(sshDir, "id_ed25519")
	if err := os.WriteFile(clientKeyPath, sshEnv.clientPrivKey, 0o600); err != nil {
		t.Fatal(err)
	}
	goodKnownHosts := filepath.Join(sshDir, "known_hosts")
	goodLine := fmt.Sprintf("[127.0.0.1]:%d %s\n", sshEnv.port, strings.TrimSpace(string(sshEnv.hostPubKey)))
	if err := os.WriteFile(goodKnownHosts, []byte(goodLine), 0o600); err != nil {
		t.Fatal(err)
	}
	badKnownHosts := filepath.Join(sshDir, "known_hosts_bad")
	badLine := fmt.Sprintf("[127.0.0.1]:%d %s\n", sshEnv.port, strings.TrimSpace(string(sshEnv.wrongHostPubKey)))
	if err := os.WriteFile(badKnownHosts, []byte(badLine), 0o600); err != nil {
		t.Fatal(err)
	}

	solirHome := filepath.Join(sshEnv.baseDir, "solir")
	layout, err := sandbox.NewLayout(filepath.Join(solirHome, "sandbox"))
	if err != nil {
		t.Fatal(err)
	}
	mgr, err := OpenManager(ManagerConfig{
		SolirHome: solirHome,
		UserHome:  fakeHome,
		Driver:    sandbox.NewDefaultDriver(),
		Layout:    layout,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if closeErr := mgr.Close(); closeErr != nil {
			t.Errorf("close ssh manager: %v", closeErr)
		}
	}()

	badProfile, err := mgr.Upsert(&clefpb.SshHostProfile{
		Id:               "bad-host",
		Name:             "Tampered Host",
		Host:             "127.0.0.1",
		Port:             sshEnv.port,
		Username:         curUser.Username,
		IdentityPath:     clientKeyPath,
		StrictKnownHosts: true,
		KnownHostsPath:   badKnownHosts,
		RemoteSocketPath: remoteSock,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.Connect(context.Background(), badProfile.GetId()); err != nil {
		t.Fatalf("connect bad-host start: %v", err)
	}
	waitSSHHostError(t, mgr, badProfile.GetId(), "Host key verification failed")

	goodProfile, err := mgr.Upsert(&clefpb.SshHostProfile{
		Id:               "real-loopback",
		Name:             "Loopback Mac",
		Host:             "127.0.0.1",
		Port:             sshEnv.port,
		Username:         curUser.Username,
		IdentityPath:     clientKeyPath,
		StrictKnownHosts: true,
		KnownHostsPath:   goodKnownHosts,
		RemoteSocketPath: remoteSock,
	})
	if err != nil {
		t.Fatal(err)
	}
	connected, err := mgr.Connect(context.Background(), goodProfile.GetId())
	if err != nil {
		t.Fatalf("connect real-loopback failed: %v", err)
	}
	localSock := connected.GetLocalTunnelSocket()
	assertForwardedUnixEcho(t, mgr, goodProfile.GetId(), localSock)

	if _, err := mgr.Disconnect(goodProfile.GetId()); err != nil {
		t.Fatalf("disconnect real-loopback: %v", err)
	}
	stageDir := filepath.Join(solirHome, "run", "ssh-stage-real-loopback")
	if _, err := os.Stat(stageDir); !os.IsNotExist(err) {
		t.Fatalf("expected staged ssh credentials dir cleaned up, stat err=%v", err)
	}
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.String()
}

type ephemeralSSHD struct {
	baseDir         string
	port            int32
	hostPubKey      []byte
	wrongHostPubKey []byte
	clientPrivKey   []byte
	cmd             *exec.Cmd
	stderr          *syncBuffer
	done            chan struct{}
}

func (e *ephemeralSSHD) stop() {
	if e.cmd != nil && e.cmd.Process != nil {
		_ = e.cmd.Process.Kill()
	}
	if e.done != nil {
		<-e.done
	}
	_ = os.RemoveAll(e.baseDir)
}

func startEphemeralOpenSSHD(t *testing.T) *ephemeralSSHD {
	t.Helper()
	baseDir, err := os.MkdirTemp("/tmp", "solir-ssh-e2e-")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(baseDir, 0o700); err != nil {
		t.Fatal(err)
	}
	hostKey := filepath.Join(baseDir, "host_ed25519")
	wrongKey := filepath.Join(baseDir, "wrong_ed25519")
	clientKey := filepath.Join(baseDir, "client_ed25519")
	for _, k := range []string{hostKey, wrongKey, clientKey} {
		cmd := exec.Command("/usr/bin/ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", k)
		if out, genErr := cmd.CombinedOutput(); genErr != nil {
			t.Fatalf("ssh-keygen %s: %v (%s)", k, genErr, string(out))
		}
	}
	hostPub, err := os.ReadFile(hostKey + ".pub")
	if err != nil {
		t.Fatal(err)
	}
	wrongPub, err := os.ReadFile(wrongKey + ".pub")
	if err != nil {
		t.Fatal(err)
	}
	clientPub, err := os.ReadFile(clientKey + ".pub")
	if err != nil {
		t.Fatal(err)
	}
	clientPriv, err := os.ReadFile(clientKey)
	if err != nil {
		t.Fatal(err)
	}
	authKeys := filepath.Join(baseDir, "authorized_keys")
	if err := os.WriteFile(authKeys, clientPub, 0o600); err != nil {
		t.Fatal(err)
	}
	port := pickFreeLoopbackPort(t)
	cfgPath := filepath.Join(baseDir, "sshd_config")
	cfgText := strings.Join([]string{
		fmt.Sprintf("Port %d", port),
		"ListenAddress 127.0.0.1",
		"HostKey " + hostKey,
		"PidFile " + filepath.Join(baseDir, "sshd.pid"),
		"AuthorizedKeysFile " + authKeys,
		"PubkeyAuthentication yes",
		"PasswordAuthentication no",
		"KbdInteractiveAuthentication no",
		"UsePAM no",
		"StrictModes no",
		"AllowTcpForwarding yes",
		"AllowStreamLocalForwarding yes",
		"StreamLocalBindUnlink yes",
		"Subsystem sftp internal-sftp",
	}, "\n") + "\n"
	if err := os.WriteFile(cfgPath, []byte(cfgText), 0o600); err != nil {
		t.Fatal(err)
	}

	stderrBuf := &syncBuffer{}
	cmd := exec.Command("/usr/sbin/sshd", "-D", "-e", "-f", cfgPath)
	cmd.Stderr = stderrBuf
	if err := cmd.Start(); err != nil {
		t.Fatalf("start ephemeral sshd: %v", err)
	}
	done := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	waitTCPListening(t, fmt.Sprintf("127.0.0.1:%d", port), stderrBuf)
	return &ephemeralSSHD{
		baseDir:         baseDir,
		port:            port,
		hostPubKey:      hostPub,
		wrongHostPubKey: wrongPub,
		clientPrivKey:   clientPriv,
		cmd:             cmd,
		stderr:          stderrBuf,
		done:            done,
	}
}

func pickFreeLoopbackPort(t *testing.T) int32 {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, portStr, err := net.SplitHostPort(ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	if err := ln.Close(); err != nil {
		t.Fatal(err)
	}
	parsed, err := strconv.ParseInt(portStr, 10, 32)
	if err != nil || parsed <= 0 || parsed > 65535 {
		t.Fatalf("invalid ephemeral port: %q (%v)", portStr, err)
	}
	return int32(parsed)
}

func waitTCPListening(t *testing.T, addr string, stderrBuf *syncBuffer) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		conn, err := net.DialTimeout("tcp", addr, 150*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			return
		}
		<-time.After(40 * time.Millisecond)
	}
	t.Fatalf("ephemeral sshd never listened on %s: %s", addr, stderrBuf.String())
}

func startUnixEchoServer(t *testing.T, sockPath string) func() {
	t.Helper()
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			conn, acceptErr := ln.Accept()
			if acceptErr != nil {
				return
			}
			go func(c net.Conn) {
				defer func() { _ = c.Close() }()
				buf := make([]byte, 256)
				n, readErr := c.Read(buf)
				if readErr != nil || n == 0 {
					return
				}
				_, _ = c.Write([]byte("ECHO:" + string(buf[:n])))
			}(conn)
		}
	}()
	return func() {
		_ = ln.Close()
		<-done
	}
}

func waitSSHHostError(t *testing.T, mgr *Manager, hostID, wantSubstr string) {
	t.Helper()
	done := mgr.tunnelDone(hostID)
	if done != nil {
		select {
		case <-done:
		case <-time.After(8 * time.Second):
			t.Fatalf("timed out waiting for tampered ssh host to fail")
		}
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		got, ok := mgr.testHost(hostID)
		if ok && got.GetState() == StateError {
			if !strings.Contains(got.GetLastError(), wantSubstr) {
				t.Fatalf("expected error containing %q, got %q", wantSubstr, got.GetLastError())
			}
			return
		}
		<-time.After(25 * time.Millisecond)
	}
	got, _ := mgr.testHost(hostID)
	t.Fatalf("expected StateError for %s, got state=%q err=%q", hostID, got.GetState(), got.GetLastError())
}

func assertForwardedUnixEcho(t *testing.T, mgr *Manager, hostID, localSock string) {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if got, ok := mgr.testHost(hostID); ok && got.GetState() == StateError {
			t.Fatalf("ssh tunnel failed before ready: %s", got.GetLastError())
		}
		conn, err := net.DialTimeout("unix", localSock, 200*time.Millisecond)
		if err == nil {
			defer func() { _ = conn.Close() }()
			if _, wErr := conn.Write([]byte("CLEF-PING")); wErr != nil {
				t.Fatalf("write tunneled unix socket: %v", wErr)
			}
			reply, rErr := io.ReadAll(conn)
			if rErr != nil {
				t.Fatalf("read tunneled unix socket: %v", rErr)
			}
			if string(reply) != "ECHO:CLEF-PING" {
				t.Fatalf("unexpected tunneled reply: %q", string(reply))
			}
			return
		}
		<-time.After(50 * time.Millisecond)
	}
	got, _ := mgr.testHost(hostID)
	t.Fatalf("timed out dialing tunneled socket %s (state=%q err=%q)", localSock, got.GetState(), got.GetLastError())
}
