package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveHomePrefersSolirHomeEnv(t *testing.T) {
	want := filepath.Join(t.TempDir(), "custom-solir")
	t.Setenv("SOLIR_HOME", want)
	t.Setenv("SKYBOT_HOME", "")

	got, err := ResolveHome()
	if err != nil {
		t.Fatalf("ResolveHome failed: %v", err)
	}
	if got != want {
		t.Fatalf("ResolveHome = %q, want %q", got, want)
	}
}

func TestResolveHomeFallsBackToDotSolir(t *testing.T) {
	fakeUserHome := t.TempDir()
	t.Setenv("SOLIR_HOME", "")
	t.Setenv("SKYBOT_HOME", "")
	t.Setenv("HOME", fakeUserHome)

	got, err := ResolveHome()
	if err != nil {
		t.Fatalf("ResolveHome failed: %v", err)
	}
	want := filepath.Join(fakeUserHome, ".solir")
	if got != want {
		t.Fatalf("ResolveHome = %q, want %q", got, want)
	}
}

func TestResolveHomeUsesLegacyDotSkybotWhenPresent(t *testing.T) {
	fakeUserHome := t.TempDir()
	legacy := filepath.Join(fakeUserHome, ".skybot")
	if err := os.MkdirAll(legacy, 0o700); err != nil {
		t.Fatalf("mkdir legacy: %v", err)
	}
	t.Setenv("SOLIR_HOME", "")
	t.Setenv("SKYBOT_HOME", "")
	t.Setenv("HOME", fakeUserHome)

	got, err := ResolveHome()
	if err != nil {
		t.Fatalf("ResolveHome failed: %v", err)
	}
	if got != legacy {
		t.Fatalf("ResolveHome = %q, want %q", got, legacy)
	}
}
