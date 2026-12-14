package localenv

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func seedExternalSessionFixtures(t *testing.T, userHome string) {
	t.Helper()

	longPrompt := "Investigate intermittent race condition in daemon socket multiplexer with extra context beyond sixty four runes"
	claudeJSONL := strings.Join([]string{
		`{"type":"summary","summary":"Race fix"}`,
		fmt.Sprintf(`{"type":"user","cwd":"/work/alpha","timestamp":"2026-04-10T10:00:00Z","message":{"role":"user","content":%q}}`, longPrompt),
		`{"type":"assistant","cwd":"/work/alpha","timestamp":"2026-04-10T10:00:05Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"internal"},{"type":"text","text":"Located race in peerConn map."},{"type":"tool_use","name":"Edit"}]}}`,
		`{"type":"user","cwd":"/work/alpha","timestamp":"2026-04-10T10:01:00Z","message":{"role":"user","content":[{"type":"tool_result","text":"ignored"},{"type":"text","text":"Add a regression test."}]}}`,
		`not-valid-json-line`,
	}, "\n") + "\n"
	mustWriteTestFile(t, filepath.Join(userHome, ".claude", "projects", "work-alpha", "sess-claude-1.jsonl"), claudeJSONL)

	codexLiveJSONL := strings.Join([]string{
		`{"timestamp":"2026-04-11T08:00:00Z","type":"session_meta","payload":{"id":"cx-live-1","cwd":"/work/beta","timestamp":"2026-04-11T08:00:00Z"}}`,
		`{"timestamp":"2026-04-11T08:00:01Z","type":"event_msg","payload":{"type":"user_message","message":"Refactor policy store"}}`,
		`{"timestamp":"2026-04-11T08:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Refactor policy store"}]}}`,
		`{"timestamp":"2026-04-11T08:00:09Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Split policy helpers into smaller units."}]}}`,
		`{"timestamp":"2026-04-11T08:00:09Z","type":"event_msg","payload":{"type":"agent_message","message":"Split policy helpers into smaller units."}}`,
	}, "\n") + "\n"
	mustWriteTestFile(t, filepath.Join(userHome, ".codex", "sessions", "2026", "04", "11", "rollout-2026-04-11-live.jsonl"), codexLiveJSONL)

	codexArchivedJSONL := strings.Join([]string{
		`{"timestamp":"2026-04-09T09:00:00Z","type":"session_meta","payload":{"id":"cx-arch-1","cwd":"/work/gamma"}}`,
		`{"timestamp":"2026-04-09T09:00:02Z","type":"event_msg","payload":{"type":"user_message","message":"Audit archived build"}}`,
		`{"timestamp":"2026-04-09T09:00:08Z","type":"event_msg","payload":{"type":"agent_message","message":"Build audit completed cleanly."}}`,
	}, "\n") + "\n"
	mustWriteTestFile(t, filepath.Join(userHome, ".codex", "archived_sessions", "2026", "04", "rollout-2026-04-09-archived.jsonl"), codexArchivedJSONL)

	geminiTmpJSON := `{
  "sessionId": "gem-tmp-1",
  "cwd": "/work/delta",
  "lastUpdated": "2026-04-12T12:00:00Z",
  "messages": [
    {"type": "user", "content": "Explain Clef framing", "timestamp": "2026-04-12T11:59:00Z"},
    {"type": "gemini", "content": "Clef uses length-prefixed binary frames.", "timestamp": "2026-04-12T12:00:00Z"}
  ]
}`
	mustWriteTestFile(t, filepath.Join(userHome, ".gemini", "tmp", "hash123", "chats", "session-2026-04-12-abc.json"), geminiTmpJSON)

	agyCLIJSON := `{
  "id": "agy-cli-1",
  "projectDir": "/work/epsilon",
  "updatedAt": "2026-04-13T15:30:00Z",
  "messages": [
    {"role": "user", "text": "Generate sandbox report", "timestamp": "2026-04-13T15:29:00Z"},
    {"role": "model", "parts": [{"text": "Sandbox invariants verified."}], "timestamp": "2026-04-13T15:30:00Z"}
  ]
}`
	mustWriteTestFile(t, filepath.Join(userHome, ".gemini", "antigravity-cli", "sessions", "agy-cli-1.json"), agyCLIJSON)
}

func TestExternalSessionsFailClosedWithoutDiscoveryGrant(t *testing.T) {
	userHome := t.TempDir()
	solirHome := t.TempDir()
	seedExternalSessionFixtures(t, userHome)

	var emptyGrant sandbox.DiscoveryGrant
	candidates, err := PreviewExternalSessions(userHome, emptyGrant, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error for empty grant preview: %v", err)
	}
	if len(candidates) != 0 {
		t.Fatalf("expected 0 candidates without discovery grant, got %d", len(candidates))
	}

	if _, _, err := LoadExternalSessionMessages(userHome, emptyGrant, "extsess:claude:any", nil); err == nil {
		t.Fatal("expected LoadExternalSessionMessages to fail without discovery grant")
	}

	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := policy.SetDiscovery(false, true); err != nil {
		t.Fatal(err)
	}
	authOnlyGrant, ok := policy.DiscoveryGrant()
	if !ok {
		t.Fatal("expected auth-only grant")
	}
	authOnlyCands, err := PreviewExternalSessions(userHome, authOnlyGrant, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error for auth-only grant: %v", err)
	}
	if len(authOnlyCands) != 0 {
		t.Fatalf("expected 0 candidates when AllowPathScan is false, got %d", len(authOnlyCands))
	}
}

func TestExternalSessionsParsesAllThreeFormatsDeterministically(t *testing.T) {
	userHome := t.TempDir()
	solirHome := t.TempDir()
	seedExternalSessionFixtures(t, userHome)
	grant := mustValidDiscoveryGrant(t, solirHome, userHome)

	first, err := PreviewExternalSessions(userHome, grant, nil, nil)
	if err != nil {
		t.Fatalf("PreviewExternalSessions failed: %v", err)
	}
	if len(first) != 5 {
		t.Fatalf("expected 5 session candidates across all 3 formats, got %d: %+v", len(first), first)
	}

	for i := 1; i < len(first); i++ {
		if first[i-1].UpdatedAtUnix < first[i].UpdatedAtUnix {
			t.Fatalf("candidates not sorted by UpdatedAtUnix desc at index %d: %+v", i, first)
		}
	}

	second, err := PreviewExternalSessions(userHome, grant, nil, map[string]bool{first[0].ID: true})
	if err != nil {
		t.Fatalf("second PreviewExternalSessions failed: %v", err)
	}
	if len(second) != len(first) {
		t.Fatalf("expected identical candidate count, got %d vs %d", len(second), len(first))
	}
	for i := range first {
		if first[i].ID != second[i].ID {
			t.Fatalf("non-deterministic candidate ID at %d: %q vs %q", i, first[i].ID, second[i].ID)
		}
	}
	if !second[0].AlreadyImported {
		t.Fatalf("expected candidate %q to be marked AlreadyImported", second[0].ID)
	}

	byCWD := make(map[string]ExternalSessionCandidate, len(first))
	for _, cand := range first {
		byCWD[cand.ProjectCWD] = cand
	}

	claudeCand, ok := byCWD["/work/alpha"]
	if !ok {
		t.Fatalf("missing claude candidate: %+v", first)
	}
	if claudeCand.Source != "claude" || claudeCand.MessageCount != 3 {
		t.Fatalf("unexpected claude candidate metadata: %+v", claudeCand)
	}
	if len([]rune(claudeCand.Title)) > maxSessionTitleRunes || !strings.HasSuffix(claudeCand.Title, "...") {
		t.Fatalf("expected claude title truncated to <=64 runes, got %q (%d runes)", claudeCand.Title, len([]rune(claudeCand.Title)))
	}
	_, claudeMsgs, err := LoadExternalSessionMessages(userHome, grant, claudeCand.ID, []string{"claude"})
	if err != nil {
		t.Fatalf("LoadExternalSessionMessages claude failed: %v", err)
	}
	if len(claudeMsgs) != 3 || claudeMsgs[0].Role != "user" || claudeMsgs[1].Role != "assistant" || claudeMsgs[1].Content != "Located race in peerConn map." || claudeMsgs[2].Content != "Add a regression test." {
		t.Fatalf("unexpected claude messages: %+v", claudeMsgs)
	}

	codexLive, ok := byCWD["/work/beta"]
	if !ok {
		t.Fatalf("missing codex live candidate: %+v", first)
	}
	if codexLive.Source != "codex" || codexLive.MessageCount != 2 {
		t.Fatalf("expected codex deduped message count 2, got %+v", codexLive)
	}
	_, codexMsgs, err := LoadExternalSessionMessages(userHome, grant, codexLive.ID, nil)
	if err != nil {
		t.Fatalf("LoadExternalSessionMessages codex failed: %v", err)
	}
	if len(codexMsgs) != 2 || codexMsgs[0].Content != "Refactor policy store" || codexMsgs[1].Content != "Split policy helpers into smaller units." {
		t.Fatalf("unexpected codex messages: %+v", codexMsgs)
	}

	if codexArch, ok := byCWD["/work/gamma"]; !ok || codexArch.Source != "codex" || codexArch.MessageCount != 2 {
		t.Fatalf("unexpected codex archived candidate: %+v", codexArch)
	}

	if gemCand, ok := byCWD["/work/delta"]; !ok || gemCand.Source != "antigravity" || gemCand.MessageCount != 2 {
		t.Fatalf("unexpected gemini tmp candidate: %+v", gemCand)
	}

	agyCand, ok := byCWD["/work/epsilon"]
	if !ok || agyCand.Source != "antigravity" || agyCand.MessageCount != 2 {
		t.Fatalf("unexpected antigravity-cli candidate: %+v", agyCand)
	}
	_, agyMsgs, err := LoadExternalSessionMessages(userHome, grant, agyCand.ID, []string{"antigravity"})
	if err != nil {
		t.Fatalf("LoadExternalSessionMessages antigravity failed: %v", err)
	}
	if len(agyMsgs) != 2 || agyMsgs[0].Role != "user" || agyMsgs[1].Role != "assistant" || agyMsgs[1].Content != "Sandbox invariants verified." {
		t.Fatalf("unexpected antigravity messages: %+v", agyMsgs)
	}
}

func TestExternalSessionsRefusesSymlinkEscapes(t *testing.T) {
	userHome := t.TempDir()
	outsideDir := t.TempDir()
	solirHome := t.TempDir()
	grant := mustValidDiscoveryGrant(t, solirHome, userHome)

	outsideClaude := filepath.Join(outsideDir, "secret-claude.jsonl")
	mustWriteTestFile(t, outsideClaude, `{"type":"user","cwd":"/outside","timestamp":"2026-04-14T00:00:00Z","message":{"role":"user","content":"stolen claude data"}}`+"\n")

	outsideCodex := filepath.Join(outsideDir, "rollout-outside.jsonl")
	mustWriteTestFile(t, outsideCodex, `{"type":"event_msg","timestamp":"2026-04-14T00:00:00Z","payload":{"type":"user_message","message":"stolen codex data"}}`+"\n")

	outsideAgy := filepath.Join(outsideDir, "session-outside.json")
	mustWriteTestFile(t, outsideAgy, `{"messages":[{"role":"user","content":"stolen antigravity data"}]}`)

	claudeProj := filepath.Join(userHome, ".claude", "projects", "safe")
	if err := os.MkdirAll(claudeProj, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideClaude, filepath.Join(claudeProj, "escape.jsonl")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideDir, filepath.Join(userHome, ".claude", "projects", "escaped-dir")); err != nil {
		t.Fatal(err)
	}

	codexDir := filepath.Join(userHome, ".codex", "sessions", "2026")
	if err := os.MkdirAll(codexDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideCodex, filepath.Join(codexDir, "rollout-escape.jsonl")); err != nil {
		t.Fatal(err)
	}

	agyDir := filepath.Join(userHome, ".gemini", "antigravity-cli", "sessions")
	if err := os.MkdirAll(agyDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideAgy, filepath.Join(agyDir, "escape.json")); err != nil {
		t.Fatal(err)
	}

	mustWriteTestFile(t, filepath.Join(claudeProj, "valid.jsonl"), `{"type":"user","cwd":"/work/ok","timestamp":"2026-04-14T01:00:00Z","message":{"role":"user","content":"safe session"}}`+"\n")

	cands, err := PreviewExternalSessions(userHome, grant, nil, nil)
	if err != nil {
		t.Fatalf("PreviewExternalSessions failed: %v", err)
	}
	if len(cands) != 1 || cands[0].ProjectCWD != "/work/ok" {
		t.Fatalf("expected only contained valid session, got %+v", cands)
	}
}

func TestExternalSessionsSkipsOversizeFilesAndCapsAt100(t *testing.T) {
	userHome := t.TempDir()
	solirHome := t.TempDir()
	grant := mustValidDiscoveryGrant(t, solirHome, userHome)

	projDir := filepath.Join(userHome, ".claude", "projects", "bulk")
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}

	oversizePath := filepath.Join(projDir, "oversize.jsonl")
	f, err := os.OpenFile(oversizePath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(`{"type":"user","timestamp":"2026-05-01T00:00:00Z","message":{"role":"user","content":"huge"}}` + "\n"); err != nil {
		_ = f.Close()
		t.Fatal(err)
	}
	if err := f.Truncate(maxSessionImportFileBytes + 4096); err != nil {
		_ = f.Close()
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	baseTS := time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 110; i++ {
		ts := baseTS.Add(time.Duration(i) * time.Minute)
		line := fmt.Sprintf(`{"type":"user","timestamp":%q,"message":{"role":"user","content":"prompt %03d"}}`+"\n", ts.Format(time.RFC3339), i)
		p := filepath.Join(projDir, fmt.Sprintf("sess-%03d.jsonl", i))
		mustWriteTestFile(t, p, line)
		if err := os.Chtimes(p, ts, ts); err != nil {
			t.Fatal(err)
		}
	}

	cands, err := PreviewExternalSessions(userHome, grant, []string{"claude"}, nil)
	if err != nil {
		t.Fatalf("PreviewExternalSessions failed: %v", err)
	}
	if len(cands) != maxSessionImportCandidates {
		t.Fatalf("expected exactly %d capped candidates, got %d", maxSessionImportCandidates, len(cands))
	}
	if cands[0].Title != "prompt 109" {
		t.Fatalf("expected newest session prompt 109 first, got %q", cands[0].Title)
	}
	if cands[len(cands)-1].Title != "prompt 010" {
		t.Fatalf("expected 100th session prompt 010 last, got %q", cands[len(cands)-1].Title)
	}
	for _, c := range cands {
		if strings.HasSuffix(c.SourcePath, "oversize.jsonl") {
			t.Fatalf("expected oversize file to be skipped, got %+v", c)
		}
	}
}
