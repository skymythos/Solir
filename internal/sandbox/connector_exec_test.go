package sandbox

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestValidateConnectorDirectoryRejectsRedLines(t *testing.T) {
	home := filepath.Join(t.TempDir(), "alice")
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatal(err)
	}
	proj := filepath.Join(home, "projects", "demo")
	if err := os.MkdirAll(proj, 0o700); err != nil {
		t.Fatal(err)
	}

	blocked := []string{
		"", "   ", "~", "~/", home, "/", "/etc", "/System/Library",
		"~/.ssh", filepath.Join(home, ".aws"), "relative/dir",
		filepath.Join(home, "Library", "Keychains"),
	}
	for _, raw := range blocked {
		if _, err := ValidateConnectorDirectory(raw, home); !errors.Is(err, ErrForbiddenConnectorDirectory) {
			t.Fatalf("ValidateConnectorDirectory(%q) = %v, want ErrForbiddenConnectorDirectory", raw, err)
		}
	}

	got, err := ValidateConnectorDirectory("~/projects/demo", home)
	if err != nil {
		t.Fatalf("ValidateConnectorDirectory(~/projects/demo) unexpected err: %v", err)
	}
	resolvedProj, _ := filepath.EvalSymlinks(proj)
	if resolvedProj != "" && got != resolvedProj {
		t.Fatalf("ValidateConnectorDirectory = %q, want %q", got, resolvedProj)
	}
}

func TestValidateJailedPathPreventsEscapeAndSymlinkBypass(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "workspace")
	outside := filepath.Join(base, "outside")
	if err := os.MkdirAll(filepath.Join(root, "sub"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outside, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "escape-link")); err != nil {
		t.Skip("symlink unsupported in environment")
	}

	okPath, err := ValidateJailedPath(root, "sub/file.txt")
	if err != nil || !filepath.IsAbs(okPath) {
		t.Fatalf("ValidateJailedPath(sub/file.txt) = (%q, %v)", okPath, err)
	}
	if _, err := ValidateJailedPath(root, "../outside/secret.txt"); !errors.Is(err, ErrPathOutsideRoot) {
		t.Fatalf("expected ErrPathOutsideRoot on traversal, got %v", err)
	}
	if _, err := ValidateJailedPath(root, "escape-link/secret.txt"); !errors.Is(err, ErrPathOutsideRoot) {
		t.Fatalf("expected ErrPathOutsideRoot on symlink escape, got %v", err)
	}
}

func TestRunConnectorCommandExecutesInsideSandbox(t *testing.T) {
	home := filepath.Join(t.TempDir(), "user")
	workDir := filepath.Join(home, "repo")
	if err := os.MkdirAll(workDir, 0o700); err != nil {
		t.Fatal(err)
	}
	sbxRoot := filepath.Join(t.TempDir(), "sandbox")

	cmdArgv := []string{"sh", "-c", "printf hello-hand"}
	if runtime.GOOS == "windows" {
		cmdArgv = []string{"cmd", "/c", "echo hello-hand"}
	}
	res, err := RunConnectorCommand(context.Background(), ConnectorCommandSpec{
		SandboxRoot: sbxRoot,
		UserHome:    home,
		RootDir:     workDir,
		Argv:        cmdArgv,
		Limit:       CommandLimit{10 * time.Second},
	})
	if err != nil {
		t.Fatalf("RunConnectorCommand: %v", err)
	}
	if res.ExitCode != 0 || res.Stdout == "" {
		t.Fatalf("unexpected RunConnectorCommand result: %+v", res)
	}
}
