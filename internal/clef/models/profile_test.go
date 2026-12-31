package models

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestNativeBindingScopeAndEpoch(t *testing.T) {
	native := &sessionlog.NativeThread{ThreadID: "n", TurnID: "t", Scope: "workspace", Account: "actor"}
	prior := sessionlog.RunFact{ID: "run", Native: native, Epoch: 1, Status: "done"}
	h := sessionlog.ThreadHistory{Previous: prior, Successful: prior, Latest: sessionlog.RunFact{Epoch: 1}}
	if ref := continuationFor(h, "workspace", false); ref.Fork || ref.ThreadID != "n" {
		t.Fatalf("did not resume: %+v", ref)
	}
	if ref := continuationFor(h, "other", false); ref.ThreadID != "" || ref.Account != "actor" {
		t.Fatalf("reused another project: %+v", ref)
	}
	h.Previous.Restored = true
	if ref := continuationFor(h, "workspace", false); !ref.Fork || ref.TurnID != "t" {
		t.Fatalf("restored response resumed in place: %+v", ref)
	}
	h.Previous.Restored = false
	h.Latest.Epoch = 2
	if ref := continuationFor(h, "workspace", false); !ref.Fork || ref.TurnID != "t" {
		t.Fatalf("edited in place: %+v", ref)
	}
	if ref := continuationFor(h, "workspace", true); ref.Account != "" || ref.ThreadID != "" {
		t.Fatal("retained previous account after handoff")
	}
}

func TestProfileBindingIsolation(t *testing.T) {
	home := t.TempDir()
	base := adapters.TurnRequest{SessionID: "s", ToolID: "claude", WorkDir: home, ExecSpecBase: sandbox.ExecSpec{ProfileID: "a"}}
	owner := profileBinding(&base, home)
	for _, change := range []func(*adapters.TurnRequest){
		func(p *adapters.TurnRequest) { p.SessionID = "t" },
		func(p *adapters.TurnRequest) { p.ExecSpecBase.ProfileID = "b" },
		func(p *adapters.TurnRequest) {
			p.Env = map[string]string{"ANTHROPIC_BASE_URL": "https://other.invalid"}
		},
		func(p *adapters.TurnRequest) { p.ToolID = "pi" },
	} {
		candidate := base
		change(&candidate)
		prior := &sessionlog.NativeThread{Account: owner, ThreadID: "other", TurnID: "turn"}
		history := sessionlog.ThreadHistory{Previous: sessionlog.RunFact{ID: "previous", Native: prior}}
		candidate.Thread = Continuation(&candidate, history, home, "", false)
		if candidate.Thread.ThreadID != "" || candidate.Thread.Account == owner {
			t.Fatal("reused stale session")
		}
	}
}

func TestProfileRoutingChange(t *testing.T) {
	for _, tc := range []struct {
		id, file, metadata, config, rewritten, changed string
	}{
		{"qwen", ".qwen/settings.json", `{"$version":2}`, `{"env":{"KEY":"first"},"model":{"name":"demo"}}`,
			`{"$version":2, "model": {"name":"demo"}, "env": {"KEY":"first"}}`,
			`{"$version":2, "model": {"name":"demo"}, "env": {"KEY":"other"}}`},
		{"grok", ".grok/config.toml", "marketplace.default_skills_installs_purged = true", `api_key = "first"`, `api_key = "first"
[marketplace]
default_skills_installs_purged = true`, `api_key = "other"
[marketplace]
default_skills_installs_purged = true`},
	} {
		t.Run(tc.id, func(t *testing.T) {
			home := t.TempDir()
			req := adapters.TurnRequest{ToolID: tc.id, SessionID: "session"}
			name := filepath.Join(home, tc.file)
			if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
				t.Fatal(err)
			}
			timestamp := time.Unix(1000, 0)
			write := func(content string) string {
				t.Helper()
				if err := os.WriteFile(name, []byte(content), 0o600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(name, timestamp, timestamp); err != nil {
					t.Fatal(err)
				}
				return profileBinding(&req, home)
			}
			if write("invalid !") != "" || write(strings.Repeat(" ", 1<<20)+tc.config) != "" {
				t.Error("unreadable profile configuration allowed native session reuse")
			}
			first := write(tc.config)
			if first == "" || first != write(tc.rewritten) {
				t.Error("cosmetic configuration update discarded the session")
			}
			if next := write(tc.changed); next == "" || next == first {
				t.Error("same-size credential replacement reused the old session")
			}
			if err := os.Remove(name); err != nil {
				t.Fatal(err)
			}
			missing := profileBinding(&req, home)
			if missing == "" || missing == first || missing != write(tc.metadata) {
				t.Error("initial profile metadata changed the account")
			}
			if err := os.Remove(name); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(filepath.Join(t.TempDir(), "settings"), name); err != nil {
				t.Fatal(err)
			}
			if profileBinding(&req, home) != "" {
				t.Error("followed a settings link")
			}
		})
	}
}
