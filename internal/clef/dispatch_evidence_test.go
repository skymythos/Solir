package clef

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestDispatchEvidenceIncludesChildWorktreeNewFile(t *testing.T) {
	env := newWaveTestEnv(t)
	child, err := env.gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{
		Title:           "Evidence worker",
		ProjectId:       env.project.GetId(),
		ParentSessionId: env.mainID,
		ToolId:          "claude",
		UseWorktree:     true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if child.GetWorktreeMode() != "worktree" || child.GetWorktreePath() == "" {
		t.Fatalf("expected an isolated child worktree, got %v", child)
	}

	if child.GetBaselineMode() != "head" || child.GetBaselineRevision() == "" {
		t.Fatal("missing private baseline")
	}
	meta, err := os.Lstat(filepath.Join(child.GetWorktreePath(), ".git"))
	if err != nil || !meta.IsDir() {
		t.Fatal("child depends on the parent Git directory")
	}
	const fileName = "dispatch-result.txt"
	const content = "Evidence produced by the child thread"
	if err := os.WriteFile(filepath.Join(child.GetWorktreePath(), fileName), []byte(content+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(env.project.GetDir(), fileName)); !os.IsNotExist(err) {
		t.Fatalf("expected file to be absent from the project checkout, got %v", err)
	}

	fixtureExecution(t, env.gw, child, "edit-evidence", "write", "done")
	wakeup := orchestration.Wake{
		ProjectID:       env.project.GetId(),
		ParentSessionID: env.mainID,
		Summaries: []orchestration.Summary{{
			ThreadID: child.GetId(),
			Status:   "done",
		}},
	}
	if strings.Contains(env.gw.reviewEvidence(wakeup), content) {
		t.Fatal("unbound edit exposed files")
	}
	wakeup.Summaries[0].RunID = "edit-evidence"
	wakeup.Summaries[0].ExpectsChanges = true
	evidence := env.gw.reviewEvidence(wakeup)
	if !strings.Contains(evidence, "[Worktree evidence "+child.GetId()+"]") {
		t.Fatalf("expected evidence for child %s, got %q", child.GetId(), evidence)
	}
	if !strings.Contains(evidence, `"path":"`+fileName+`"`) {
		t.Fatalf("expected evidence for new file %s, got %q", fileName, evidence)
	}
	if !strings.Contains(evidence, "+"+content+`\n`) {
		t.Fatalf("expected added file content %q in evidence, got %q", content, evidence)
	}

	wakeup.ParentSessionID = "unrelated"
	if strings.Contains(env.gw.reviewEvidence(wakeup), content) {
		t.Fatal("review leaked across coordinators")
	}
}
