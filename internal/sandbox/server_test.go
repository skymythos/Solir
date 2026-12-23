package sandbox

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestOfflineToolIOAndIsolation(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		return
	}
	home := t.TempDir()
	copyDir := filepath.Join(home, "worktree")
	if err := os.Mkdir(copyDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(copyDir, "input"), []byte("copy"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "private"), []byte("secret"), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	p, err := StartOffline(ctx, OfflineTool{
		Driver: NewDefaultDriver(), UserHome: home, WorkDir: copyDir, Binary: "/bin/sh",
		Args: []string{"-c", `cat input || exit 1
cat ../private 2>/dev/null && exit 2
(echo leak > input) 2>/dev/null && exit 3
(echo yes > "$HOME/cache") || exit 4
cat`},
	})
	if runtime.GOOS == "linux" && errors.Is(err, ErrOfflineUnavailable) {
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if _, err := io.WriteString(p.Input, "-stdio"); err != nil {
		t.Fatal(err)
	}
	if err := p.Input.Close(); err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(p.Output)
	if err != nil {
		t.Fatal(err)
	}
	if err := p.Wait(); err != nil || !bytes.Equal(data, []byte("copy-stdio")) {
		t.Fatalf("stdio %q, result %v", data, err)
	}
}

type unsupportedOfflineDriver struct{ Driver }

func (unsupportedOfflineDriver) Prepare(_ context.Context, _ ExecSpec) (*PreparedCmd, error) {
	return &PreparedCmd{}, nil
}

func TestOfflineRequiresIsolation(t *testing.T) {
	tool := OfflineTool{Driver: unsupportedOfflineDriver{}, UserHome: t.TempDir(), Binary: filepath.Join(t.TempDir(), "viewer")}
	if _, err := StartOffline(t.Context(), tool); !errors.Is(err, ErrOfflineUnavailable) {
		t.Fatal(err)
	}
	tool.RuntimePaths = []string{filepath.Join(tool.UserHome, ".ssh")}
	if _, err := StartOffline(t.Context(), tool); !errors.Is(err, ErrOfflineUnavailable) {
		t.Fatal(err)
	}
}
