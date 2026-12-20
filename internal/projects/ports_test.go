package projects

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestParseLsofAndSSListeningOutputs(t *testing.T) {
	lsofSample := "p4242\ncnode\nf19\nn127.0.0.1:3000\nf20\nn[::1]:3000\np9001\ncvite\nn*:5173 (LISTEN)\n"
	gotLsof := parseLsofListeningOutput(lsofSample)
	if len(gotLsof) != 3 {
		t.Fatalf("expected 3 lsof entries, got %+v", gotLsof)
	}
	if gotLsof[0].PID != 4242 || gotLsof[0].Command != "node" || gotLsof[0].Port != 3000 || gotLsof[0].Address != "127.0.0.1" {
		t.Fatalf("unexpected first lsof entry: %+v", gotLsof[0])
	}
	if gotLsof[2].PID != 9001 || gotLsof[2].Command != "vite" || gotLsof[2].Port != 5173 || gotLsof[2].Address != "*" {
		t.Fatalf("unexpected third lsof entry: %+v", gotLsof[2])
	}

	cwdSample := "p4242\nfcwd\nn/tmp/demo-project/web\np9001\nfcwd\nn/tmp/other\n"
	cwds := parseLsofCwdOutput(cwdSample)
	if cwds[4242] != "/tmp/demo-project/web" || cwds[9001] != "/tmp/other" {
		t.Fatalf("unexpected parsed cwds: %+v", cwds)
	}

	ssSample := `State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process
LISTEN 0      511    127.0.0.1:8080     0.0.0.0:*         users:(("python3",pid=777,fd=4))
LISTEN 0      128    [::]:5173          [::]:*            users:(("node",pid=888,fd=12))
`
	gotSS := parseSSListeningOutput(ssSample)
	if len(gotSS) != 2 {
		t.Fatalf("expected 2 ss entries, got %+v", gotSS)
	}
	if gotSS[0].PID != 777 || gotSS[0].Command != "python3" || gotSS[0].Port != 8080 {
		t.Fatalf("unexpected ss entry 0: %+v", gotSS[0])
	}
	if gotSS[1].PID != 888 || gotSS[1].Command != "node" || gotSS[1].Port != 5173 {
		t.Fatalf("unexpected ss entry 1: %+v", gotSS[1])
	}
}

func TestLocalListeningURL(t *testing.T) {
	tests := []struct {
		address string
		port    int
		want    string
	}{
		{"::1", 3000, "http://[::1]:3000"},
		{"[::1]", 3000, "http://[::1]:3000"},
		{"::", 8080, "http://[::1]:8080"},
		{"[::]", 8080, "http://[::1]:8080"},
		{" \t[::1]\n", 5173, "http://[::1]:5173"},
		{"127.0.0.1", 3000, "http://127.0.0.1:3000"},
		{"0.0.0.0", 3000, "http://127.0.0.1:3000"},
		{"*", 5173, "http://127.0.0.1:5173"},
		{"", 5173, "http://127.0.0.1:5173"},
		{" \t", 5173, "http://127.0.0.1:5173"},
		{"192.0.2.1", 8080, "http://127.0.0.1:8080"},
		{"2001:db8::1", 8080, "http://127.0.0.1:8080"},
		{"example.com/path", 8080, "http://127.0.0.1:8080"},
	}
	for _, tt := range tests {
		if got := localListeningURL(tt.address, tt.port); got != tt.want {
			t.Errorf("localListeningURL(%q, %d) = %q, want %q", tt.address, tt.port, got, tt.want)
		}
	}
}

func TestDualStackListeningRows(t *testing.T) {
	tests := []struct {
		name    string
		entries []ListeningPortEntry
	}{
		{
			name:    "lsof",
			entries: parseLsofListeningOutput("p4242\ncnode\nn127.0.0.1:3000\nn[::1]:3000\nn127.0.0.1:3000\n"),
		},
		{
			name: "ss",
			entries: parseSSListeningOutput(`LISTEN 0 128 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=4242,fd=4))
LISTEN 0 128 [::1]:3000 [::]:* users:(("node",pid=4242,fd=5))
LISTEN 0 128 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=4242,fd=4))
`),
		},
	}
	for _, tt := range tests {
		if len(tt.entries) != 2 {
			t.Fatalf("%s: expected 2 listening rows, got %+v", tt.name, tt.entries)
		}
		sortListeningPorts(tt.entries)
		ipv4, ipv6 := tt.entries[0], tt.entries[1]
		if ipv4.PID != 4242 || ipv6.PID != 4242 || ipv4.Port != 3000 || ipv6.Port != 3000 || ipv4.Address != "127.0.0.1" || ipv6.Address != "[::1]" {
			t.Fatalf("%s: unexpected listening rows: %+v", tt.name, tt.entries)
		}
		if localListeningURL(ipv4.Address, ipv4.Port) != "http://127.0.0.1:3000" || localListeningURL(ipv6.Address, ipv6.Port) != "http://[::1]:3000" {
			t.Fatalf("%s: unexpected local URLs for listening rows: %+v", tt.name, tt.entries)
		}
	}
}

func TestMatchProjectIDForCwdPicksMostSpecificMatch(t *testing.T) {
	base := t.TempDir()
	rootProj := filepath.Join(base, "monorepo")
	nestedProj := filepath.Join(rootProj, "apps", "web")
	subDir := filepath.Join(nestedProj, "src")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}
	projects := normalizeProjectDirsForPortMap(map[string]string{
		"proj-root":   rootProj,
		"proj-nested": nestedProj,
	})
	if got := matchProjectIDForCwd(subDir, projects); got != "proj-nested" {
		t.Fatalf("expected most-specific proj-nested, got %q", got)
	}
	if got := matchProjectIDForCwd(rootProj, projects); got != "proj-root" {
		t.Fatalf("expected proj-root, got %q", got)
	}
	if got := matchProjectIDForCwd(t.TempDir(), projects); got != "" {
		t.Fatalf("expected empty project match for unrelated dir, got %q", got)
	}
}

func TestListListeningPortsDetectsLiveLoopbackListener(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("live listener scan test runs on darwin/linux")
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = ln.Close() }()

	tcpAddr := ln.Addr().(*net.TCPAddr)
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	entries, err := ListListeningPorts(context.Background(), map[string]string{
		"proj-self": cwd,
	})
	if err != nil {
		t.Fatalf("ListListeningPorts: %v", err)
	}
	selfPID := os.Getpid()
	for _, e := range entries {
		if e.Port == tcpAddr.Port && e.PID == selfPID {
			if !e.OwnedBySolir {
				t.Fatalf("expected OwnedBySolir=true for self listener: %+v", e)
			}
			if e.ProjectID != "proj-self" {
				t.Fatalf("expected ProjectID=proj-self, got %+v", e)
			}
			return
		}
	}
	t.Fatalf("expected live listener port %d pid %d in results: %+v", tcpAddr.Port, selfPID, entries)
}

func TestKillListeningPortRefusesSystemAndProtectedPIDs(t *testing.T) {
	if err := KillListeningPort(0, nil); err == nil {
		t.Fatalf("expected refusal for pid 0")
	}
	if err := KillListeningPort(1, nil); err == nil {
		t.Fatalf("expected refusal for pid 1")
	}
	if err := KillListeningPort(os.Getpid(), nil); err == nil {
		t.Fatalf("expected refusal for self pid")
	}
	if err := KillListeningPort(os.Getppid(), nil); err == nil {
		t.Fatalf("expected refusal for parent pid")
	}
	if err := KillListeningPort(999999, map[int]bool{999999: true}); err == nil {
		t.Fatalf("expected refusal for protected pid")
	}
}
