package remote

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"go.uber.org/goleak"
)

func TestMain(m *testing.M) {
	goleak.VerifyTestMain(m)
}

type sleepBridgeDriver struct {
	inner        sandbox.Driver
	prepareCalls atomic.Int32

	mu       sync.Mutex
	lastSpec sandbox.ExecSpec
}

func newSleepBridgeDriver() *sleepBridgeDriver {
	return &sleepBridgeDriver{inner: sandbox.NewDefaultDriver()}
}

func (d *sleepBridgeDriver) Kind() sandbox.DriverKind {
	return d.inner.Kind()
}

func (d *sleepBridgeDriver) Prepare(ctx context.Context, spec sandbox.ExecSpec) (*sandbox.PreparedCmd, error) {
	d.prepareCalls.Add(1)
	d.mu.Lock()
	d.lastSpec = spec
	d.lastSpec.Args = slices.Clone(spec.Args)
	d.mu.Unlock()

	runSpec := spec
	runSpec.Args = []string{"60"}
	return d.inner.Prepare(ctx, runSpec)
}

func (d *sleepBridgeDriver) snapshotLastSpec() sandbox.ExecSpec {
	d.mu.Lock()
	defer d.mu.Unlock()
	copied := d.lastSpec
	copied.Args = slices.Clone(d.lastSpec.Args)
	return copied
}

func createTempKnownHosts(t *testing.T, dir string) string {
	t.Helper()
	p := filepath.Join(dir, "known_hosts")
	if err := os.WriteFile(p, []byte("build.internal ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey\n"), 0o600); err != nil {
		t.Fatalf("write known_hosts: %v", err)
	}
	return p
}

func TestValidateHostProfileSecurityAndDefaults(t *testing.T) {
	valid, err := ValidateHostProfile(&clefpb.SshHostProfile{
		Host:             "prod.internal",
		Username:         "ops",
		StrictKnownHosts: true,
	})
	if err != nil {
		t.Fatalf("ValidateHostProfile valid profile failed: %v", err)
	}
	if valid.GetPort() != DefaultSSHPort {
		t.Fatalf("expected default port %d, got %d", DefaultSSHPort, valid.GetPort())
	}
	if valid.GetName() != "prod.internal" {
		t.Fatalf("expected default name prod.internal, got %q", valid.GetName())
	}
	if valid.GetRemoteSocketPath() != DefaultRemoteSocketPath {
		t.Fatalf("expected default remote socket %q, got %q", DefaultRemoteSocketPath, valid.GetRemoteSocketPath())
	}

	_, err = ValidateHostProfile(&clefpb.SshHostProfile{
		Host:             "prod.internal",
		Username:         "ops",
		StrictKnownHosts: false,
	})
	if err == nil || !strings.Contains(err.Error(), "strict known_hosts verification cannot be disabled") {
		t.Fatalf("expected strict known_hosts rejection, got: %v", err)
	}

	invalidCases := []struct {
		name    string
		profile *clefpb.SshHostProfile
	}{
		{
			name:    "nil_profile",
			profile: nil,
		},
		{
			name: "empty_host",
			profile: &clefpb.SshHostProfile{
				Username:         "ops",
				StrictKnownHosts: true,
			},
		},
		{
			name: "empty_username",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				StrictKnownHosts: true,
			},
		},
		{
			name: "port_negative",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Port:             -1,
				Username:         "ops",
				StrictKnownHosts: true,
			},
		},
		{
			name: "port_too_high",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Port:             65536,
				Username:         "ops",
				StrictKnownHosts: true,
			},
		},
		{
			name: "option_injection_host",
			profile: &clefpb.SshHostProfile{
				Host:             "-oProxyCommand=id",
				Username:         "ops",
				StrictKnownHosts: true,
			},
		},
		{
			name: "option_injection_username",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "-oProxyCommand=id",
				StrictKnownHosts: true,
			},
		},
		{
			name: "option_injection_identity",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops",
				IdentityPath:     "-F/tmp/evil",
				StrictKnownHosts: true,
			},
		},
		{
			name: "option_injection_known_hosts",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops",
				KnownHostsPath:   "-oStrictHostKeyChecking=no",
				StrictKnownHosts: true,
			},
		},
		{
			name: "option_injection_remote_socket",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops",
				RemoteSocketPath: "-L8080:127.0.0.1:80",
				StrictKnownHosts: true,
			},
		},
		{
			name: "whitespace_in_host",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal extra",
				Username:         "ops",
				StrictKnownHosts: true,
			},
		},
		{
			name: "newline_in_username",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops\nid",
				StrictKnownHosts: true,
			},
		},
		{
			name: "control_char_in_identity",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops",
				IdentityPath:     "/keys/id\x00key",
				StrictKnownHosts: true,
			},
		},
		{
			name: "whitespace_in_known_hosts",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops",
				KnownHostsPath:   "/keys/known hosts",
				StrictKnownHosts: true,
			},
		},
		{
			name: "whitespace_in_remote_socket",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops",
				RemoteSocketPath: "/run/solir d.sock",
				StrictKnownHosts: true,
			},
		},
		{
			name: "known_hosts_dev_null",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops",
				KnownHostsPath:   "/dev/null",
				StrictKnownHosts: true,
			},
		},
		{
			name: "known_hosts_none",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops",
				KnownHostsPath:   "none",
				StrictKnownHosts: true,
			},
		},
		{
			name: "colon_in_remote_socket",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops",
				RemoteSocketPath: "127.0.0.1:8080",
				StrictKnownHosts: true,
			},
		},
		{
			name: "at_smuggling_in_username",
			profile: &clefpb.SshHostProfile{
				Host:             "prod.internal",
				Username:         "ops@attacker.invalid",
				StrictKnownHosts: true,
			},
		},
		{
			name: "path_traversal_in_id",
			profile: &clefpb.SshHostProfile{
				Id:               "../escape",
				Host:             "prod.internal",
				Username:         "ops",
				StrictKnownHosts: true,
			},
		},
	}

	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ValidateHostProfile(tc.profile); err == nil {
				t.Fatalf("expected ValidateHostProfile(%s) to fail", tc.name)
			}
		})
	}
}

func TestBuildSSHTunnelArgsFIDOAndCustomPort(t *testing.T) {
	profile := &clefpb.SshHostProfile{
		Id:               "gpu-1",
		Name:             "GPU Box",
		Host:             "gpu.internal",
		Port:             2222,
		Username:         "ops",
		IdentityPath:     "/keys/id_ed25519_sk",
		FidoResidentAuth: true,
		StrictKnownHosts: true,
		KnownHostsPath:   "/keys/known_hosts",
		RemoteSocketPath: "/home/ops/.solir/run/solird.sock",
	}
	got, err := BuildSSHTunnelArgs(profile, "/var/solir/run/ssh-gpu-1.sock")
	if err != nil {
		t.Fatalf("BuildSSHTunnelArgs failed: %v", err)
	}
	want := []string{
		"-N",
		"-T",
		"-o", "BatchMode=yes",
		"-o", "ExitOnForwardFailure=yes",
		"-o", "StrictHostKeyChecking=yes",
		"-o", "ServerAliveInterval=15",
		"-o", "ServerAliveCountMax=3",
		"-o", "UserKnownHostsFile=/keys/known_hosts",
		"-p", "2222",
		"-L", "/var/solir/run/ssh-gpu-1.sock:/home/ops/.solir/run/solird.sock",
		"-i", "/keys/id_ed25519_sk",
		"-o", "SecurityKeyProvider=internal",
		"-o", "IdentitiesOnly=yes",
		"ops@gpu.internal",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("BuildSSHTunnelArgs mismatch:\ngot:  %#v\nwant: %#v", got, want)
	}

	minimal := &clefpb.SshHostProfile{
		Host:             "dev.internal",
		Username:         "dev",
		StrictKnownHosts: true,
		KnownHostsPath:   "/keys/known_hosts",
	}
	gotMinimal, err := BuildSSHTunnelArgs(minimal, "/var/solir/run/ssh-dev.sock")
	if err != nil {
		t.Fatalf("BuildSSHTunnelArgs minimal failed: %v", err)
	}
	wantMinimal := []string{
		"-N",
		"-T",
		"-o", "BatchMode=yes",
		"-o", "ExitOnForwardFailure=yes",
		"-o", "StrictHostKeyChecking=yes",
		"-o", "ServerAliveInterval=15",
		"-o", "ServerAliveCountMax=3",
		"-o", "UserKnownHostsFile=/keys/known_hosts",
		"-p", "22",
		"-L", "/var/solir/run/ssh-dev.sock:" + DefaultRemoteSocketPath,
		"dev@dev.internal",
	}
	if !slices.Equal(gotMinimal, wantMinimal) {
		t.Fatalf("BuildSSHTunnelArgs minimal mismatch:\ngot:  %#v\nwant: %#v", gotMinimal, wantMinimal)
	}

	if _, err := BuildSSHTunnelArgs(minimal, "-evil"); err == nil {
		t.Fatal("expected BuildSSHTunnelArgs to reject local socket starting with '-'")
	}
	if _, err := BuildSSHTunnelArgs(minimal, "/tmp/bad:sock"); err == nil {
		t.Fatal("expected BuildSSHTunnelArgs to reject local socket containing ':'")
	}
}

func TestManagerPersistenceReloadAndPermissions(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	knownHosts := createTempKnownHosts(t, t.TempDir())

	mgr, err := OpenManager(ManagerConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
	})
	if err != nil {
		t.Fatalf("OpenManager: %v", err)
	}
	defer func() {
		if closeErr := mgr.Close(); closeErr != nil {
			t.Fatalf("Close: %v", closeErr)
		}
	}()

	hostB, err := mgr.Upsert(&clefpb.SshHostProfile{
		Name:             "Zeta Box",
		Host:             "zeta.internal",
		Port:             2200,
		Username:         "zeta",
		IdentityPath:     "/keys/zeta",
		FidoResidentAuth: true,
		StrictKnownHosts: true,
		KnownHostsPath:   knownHosts,
		RemoteSocketPath: "/srv/solird.sock",
	})
	if err != nil {
		t.Fatalf("Upsert hostB: %v", err)
	}
	if hostB.GetId() == "" {
		t.Fatal("expected Upsert to generate non-empty host ID")
	}
	if hostB.GetState() != StateDisconnected {
		t.Fatalf("expected initial state %q, got %q", StateDisconnected, hostB.GetState())
	}

	hostA, err := mgr.Upsert(&clefpb.SshHostProfile{
		Id:                "alpha-1",
		Name:              "Alpha Box",
		Host:              "alpha.internal",
		Username:          "alpha",
		StrictKnownHosts:  true,
		KnownHostsPath:    knownHosts,
		State:             StateConnected,
		LocalTunnelSocket: "/tmp/spoofed.sock",
	})
	if err != nil {
		t.Fatalf("Upsert hostA: %v", err)
	}
	if hostA.GetState() != StateDisconnected || hostA.GetLocalTunnelSocket() != "" {
		t.Fatalf("expected Upsert to ignore spoofed runtime state, got state=%q sock=%q", hostA.GetState(), hostA.GetLocalTunnelSocket())
	}

	listed := mgr.List()
	if len(listed) != 2 || listed[0].GetId() != "alpha-1" || listed[1].GetId() != hostB.GetId() {
		t.Fatalf("expected deterministic Name/ID sort [alpha-1, %s], got %+v", hostB.GetId(), listed)
	}

	storePath := filepath.Join(solirHome, "meta", "ssh_hosts.json")
	info, err := os.Stat(storePath)
	if err != nil {
		t.Fatalf("stat ssh_hosts.json: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected ssh_hosts.json mode 0600, got %o", info.Mode().Perm())
	}

	raw, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatalf("read ssh_hosts.json: %v", err)
	}
	var payload persistedSSHHostsFile
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("decode ssh_hosts.json: %v", err)
	}
	for i := range payload.Hosts {
		payload.Hosts[i].State = StateConnected
		payload.Hosts[i].LocalTunnelSocket = "/tmp/stale-reload.sock"
	}
	mutated, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		t.Fatalf("encode mutated ssh_hosts.json: %v", err)
	}
	if err := os.WriteFile(storePath, mutated, 0o600); err != nil {
		t.Fatalf("write mutated ssh_hosts.json: %v", err)
	}

	reloaded, err := OpenManager(ManagerConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
	})
	if err != nil {
		t.Fatalf("OpenManager reload: %v", err)
	}
	defer func() {
		if closeErr := reloaded.Close(); closeErr != nil {
			t.Fatalf("Close reloaded: %v", closeErr)
		}
	}()

	reloadedList := reloaded.List()
	if len(reloadedList) != 2 {
		t.Fatalf("expected 2 reloaded hosts, got %d", len(reloadedList))
	}
	for _, h := range reloadedList {
		if h.GetState() != StateDisconnected || h.GetLocalTunnelSocket() != "" {
			t.Fatalf("expected reloaded host %q state disconnected and empty socket, got state=%q sock=%q",
				h.GetId(), h.GetState(), h.GetLocalTunnelSocket())
		}
	}
	gotZeta, ok := reloaded.testHost(hostB.GetId())
	if !ok || gotZeta.GetPort() != 2200 || !gotZeta.GetFidoResidentAuth() || gotZeta.GetRemoteSocketPath() != "/srv/solird.sock" {
		t.Fatalf("reloaded hostB fields mismatch: ok=%v host=%+v", ok, gotZeta)
	}

	deleted, err := reloaded.Delete("alpha-1")
	if err != nil || !deleted {
		t.Fatalf("expected Delete(alpha-1) = (true, nil), got (%v, %v)", deleted, err)
	}
	deletedMissing, err := reloaded.Delete("does-not-exist")
	if err != nil || deletedMissing {
		t.Fatalf("expected Delete(missing) = (false, nil), got (%v, %v)", deletedMissing, err)
	}

	falseVal := false
	payload.Hosts[0].StrictKnownHosts = &falseVal
	tampered, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		t.Fatalf("encode tampered ssh_hosts.json: %v", err)
	}
	if err := os.WriteFile(storePath, tampered, 0o600); err != nil {
		t.Fatalf("write tampered ssh_hosts.json: %v", err)
	}
	if _, err := OpenManager(ManagerConfig{SolirHome: solirHome, UserHome: userHome}); err == nil {
		t.Fatal("expected OpenManager to fail closed when persisted strictKnownHosts is false")
	}

	payload.Hosts[0].StrictKnownHosts = nil
	omittedStrict, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		t.Fatalf("encode omitted-strict ssh_hosts.json: %v", err)
	}
	if err := os.WriteFile(storePath, omittedStrict, 0o600); err != nil {
		t.Fatalf("write omitted-strict ssh_hosts.json: %v", err)
	}
	defaultStrictMgr, err := OpenManager(ManagerConfig{SolirHome: solirHome, UserHome: userHome})
	if err != nil {
		t.Fatalf("OpenManager with omitted strictKnownHosts: %v", err)
	}
	defer func() {
		if closeErr := defaultStrictMgr.Close(); closeErr != nil {
			t.Fatalf("Close defaultStrictMgr: %v", closeErr)
		}
	}()
	for _, h := range defaultStrictMgr.List() {
		if !h.GetStrictKnownHosts() {
			t.Fatalf("expected omitted strictKnownHosts to default true, got false for %q", h.GetId())
		}
	}
}

func TestManagerConnectRejectsMissingKnownHosts(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatalf("NewLayout: %v", err)
	}
	bridge := newSleepBridgeDriver()
	mgr, err := OpenManager(ManagerConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Driver:    bridge,
		Layout:    layout,
		SSHBinary: "/bin/sleep",
	})
	if err != nil {
		t.Fatalf("OpenManager: %v", err)
	}
	defer func() {
		if closeErr := mgr.Close(); closeErr != nil {
			t.Fatalf("Close: %v", closeErr)
		}
	}()

	missingPath := filepath.Join(t.TempDir(), "does_not_exist_known_hosts")
	host, err := mgr.Upsert(&clefpb.SshHostProfile{
		Id:               "missing-kh",
		Host:             "prod.internal",
		Username:         "ops",
		StrictKnownHosts: true,
		KnownHostsPath:   missingPath,
	})
	if err != nil {
		t.Fatalf("Upsert: %v", err)
	}

	if _, err := mgr.Connect(context.Background(), host.GetId()); err == nil || !strings.Contains(err.Error(), "known_hosts") {
		t.Fatalf("expected missing known_hosts connect error, got: %v", err)
	}
	if bridge.prepareCalls.Load() != 0 {
		t.Fatalf("expected zero sandbox launches on missing known_hosts, got %d", bridge.prepareCalls.Load())
	}
	after, ok := mgr.testHost(host.GetId())
	if !ok || after.GetState() != StateError || after.GetLocalTunnelSocket() != "" {
		t.Fatalf("expected error state after failed connect, got ok=%v host=%+v", ok, after)
	}

	devNullLink := filepath.Join(t.TempDir(), "known_hosts_link")
	if err := os.Symlink("/dev/null", devNullLink); err != nil {
		t.Fatalf("symlink /dev/null: %v", err)
	}
	hostNull, err := mgr.Upsert(&clefpb.SshHostProfile{
		Id:               "symlink-devnull",
		Host:             "prod.internal",
		Username:         "ops",
		StrictKnownHosts: true,
		KnownHostsPath:   devNullLink,
	})
	if err != nil {
		t.Fatalf("Upsert symlink-devnull: %v", err)
	}
	if _, err := mgr.Connect(context.Background(), hostNull.GetId()); err == nil {
		t.Fatal("expected Connect to reject symlink pointing to /dev/null")
	}
}

func TestManagerConnectDisconnectLifecycle(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	knownHosts := createTempKnownHosts(t, t.TempDir())
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatalf("NewLayout: %v", err)
	}
	fixedNow := time.Date(2026, time.July, 15, 10, 30, 0, 0, time.UTC)
	bridge := newSleepBridgeDriver()

	mgr, err := OpenManager(ManagerConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Driver:    bridge,
		Layout:    layout,
		SSHBinary: "/bin/sleep",
		Now:       func() time.Time { return fixedNow },
	})
	if err != nil {
		t.Fatalf("OpenManager: %v", err)
	}
	defer func() {
		if closeErr := mgr.Close(); closeErr != nil {
			t.Fatalf("Close: %v", closeErr)
		}
	}()

	host, err := mgr.Upsert(&clefpb.SshHostProfile{
		Id:               "build-box",
		Name:             "Build Box",
		Host:             "build.internal",
		Port:             2222,
		Username:         "ops",
		FidoResidentAuth: true,
		StrictKnownHosts: true,
		KnownHostsPath:   knownHosts,
		RemoteSocketPath: "/home/ops/.solir/run/solird.sock",
	})
	if err != nil {
		t.Fatalf("Upsert: %v", err)
	}

	expectedSock := filepath.Join(solirHome, "run", "ssh-build-box.sock")
	if err := os.MkdirAll(filepath.Dir(expectedSock), 0o700); err != nil {
		t.Fatalf("mkdir run dir: %v", err)
	}
	if err := os.WriteFile(expectedSock, []byte("stale"), 0o600); err != nil {
		t.Fatalf("write stale socket marker: %v", err)
	}

	connected, err := mgr.Connect(context.Background(), host.GetId())
	if err != nil {
		t.Fatalf("Connect: %v", err)
	}
	if connected.GetState() != StateConnected {
		t.Fatalf("expected state %q, got %q", StateConnected, connected.GetState())
	}
	if connected.GetLocalTunnelSocket() != expectedSock {
		t.Fatalf("expected local socket %q, got %q", expectedSock, connected.GetLocalTunnelSocket())
	}
	if connected.GetLastConnectedAt() != fixedNow.Format(time.RFC3339) {
		t.Fatalf("expected lastConnectedAt %q, got %q", fixedNow.Format(time.RFC3339), connected.GetLastConnectedAt())
	}
	if _, statErr := os.Stat(expectedSock); !os.IsNotExist(statErr) {
		t.Fatalf("expected stale socket file to be removed before start, statErr=%v", statErr)
	}

	spec := bridge.snapshotLastSpec()
	if spec.Binary != "/bin/sleep" || !spec.AllowDirect || spec.Layout != layout || spec.UserHome != userHome {
		t.Fatalf("unexpected ExecSpec: %+v", spec)
	}
	wantArgs, err := BuildSSHTunnelArgs(host, expectedSock)
	if err != nil {
		t.Fatalf("BuildSSHTunnelArgs: %v", err)
	}
	if !slices.Equal(spec.Args, wantArgs) {
		t.Fatalf("tunnel ExecSpec args mismatch:\ngot:  %#v\nwant: %#v", spec.Args, wantArgs)
	}

	again, err := mgr.Connect(context.Background(), host.GetId())
	if err != nil {
		t.Fatalf("idempotent Connect: %v", err)
	}
	if again.GetState() != StateConnected || bridge.prepareCalls.Load() != 1 {
		t.Fatalf("expected idempotent Connect to reuse active tunnel, calls=%d state=%q", bridge.prepareCalls.Load(), again.GetState())
	}

	disconnected, err := mgr.Disconnect(host.GetId())
	if err != nil {
		t.Fatalf("Disconnect: %v", err)
	}
	if disconnected.GetState() != StateDisconnected || disconnected.GetLocalTunnelSocket() != "" {
		t.Fatalf("expected disconnected state after Disconnect, got %+v", disconnected)
	}
	if _, err := mgr.Disconnect(host.GetId()); err != nil {
		t.Fatalf("idempotent Disconnect failed: %v", err)
	}

	if _, err := mgr.Connect(context.Background(), host.GetId()); err != nil {
		t.Fatalf("reconnect before Delete: %v", err)
	}
	deleted, err := mgr.Delete(host.GetId())
	if err != nil || !deleted {
		t.Fatalf("Delete while connected failed: deleted=%v err=%v", deleted, err)
	}

	host2, err := mgr.Upsert(&clefpb.SshHostProfile{
		Id:               "gpu-2",
		Host:             "gpu2.internal",
		Username:         "ops",
		StrictKnownHosts: true,
		KnownHostsPath:   knownHosts,
	})
	if err != nil {
		t.Fatalf("Upsert host2: %v", err)
	}
	if _, err := mgr.Connect(context.Background(), host2.GetId()); err != nil {
		t.Fatalf("Connect host2: %v", err)
	}
	if err := mgr.Close(); err != nil {
		t.Fatalf("Close with active tunnel: %v", err)
	}
	if _, err := mgr.Connect(context.Background(), host2.GetId()); err == nil {
		t.Fatal("expected Connect after Close to fail")
	}
}

func TestManagerUnexpectedTunnelExitUpdatesState(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	knownHosts := createTempKnownHosts(t, t.TempDir())
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatalf("NewLayout: %v", err)
	}

	mgr, err := OpenManager(ManagerConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Driver:    sandbox.NewDefaultDriver(),
		Layout:    layout,
		SSHBinary: "/bin/sleep",
	})
	if err != nil {
		t.Fatalf("OpenManager: %v", err)
	}
	defer func() {
		if closeErr := mgr.Close(); closeErr != nil {
			t.Fatalf("Close: %v", closeErr)
		}
	}()

	host, err := mgr.Upsert(&clefpb.SshHostProfile{
		Id:               "crash-box",
		Host:             "crash.internal",
		Username:         "ops",
		StrictKnownHosts: true,
		KnownHostsPath:   knownHosts,
	})
	if err != nil {
		t.Fatalf("Upsert: %v", err)
	}

	if _, err := mgr.Connect(context.Background(), host.GetId()); err != nil {
		t.Fatalf("Connect: %v", err)
	}
	if done := mgr.tunnelDone(host.GetId()); done != nil {
		<-done
	}

	after, ok := mgr.testHost(host.GetId())
	if !ok {
		t.Fatal("expected host to still exist after unexpected tunnel exit")
	}
	if after.GetState() != StateError {
		t.Fatalf("expected state %q after unexpected exit, got %q", StateError, after.GetState())
	}
	if after.GetLocalTunnelSocket() != "" {
		t.Fatalf("expected cleared local socket after unexpected exit, got %q", after.GetLocalTunnelSocket())
	}
	if after.GetLastError() == "" {
		t.Fatal("expected non-empty LastError after unexpected exit")
	}
}

func (m *Manager) testHost(id string) (*clefpb.SshHostProfile, bool) {
	for _, host := range m.List() {
		if host.GetId() == id {
			return host, true
		}
	}
	return nil, false
}

func (m *Manager) tunnelDone(hostID string) <-chan struct{} {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if tunnel := m.tunnels[hostID]; tunnel != nil {
		return tunnel.done
	}
	return nil
}
