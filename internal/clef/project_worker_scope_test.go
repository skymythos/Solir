package clef

import (
	"os"
	"path/filepath"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func setupReadOnlyPoolFixtures(t *testing.T, gw *Gateway, projID, projectDir, toolID string) (string, string, string, string, *sandbox.SandboxLayout) {
	t.Helper()
	layout, err := gw.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	wtDir := filepath.Join(layout.Root, "worktrees", projID, "wt-a")
	if err := os.MkdirAll(wtDir, 0o700); err != nil {
		t.Fatal(err)
	}
	mainID := projID + "-main"
	ro1ID := projID + "-ro1"
	ro2ID := projID + "-ro2"
	wtID := projID + "-wt"
	gw.stateMu.Lock()
	gw.projectsMeta[projID] = &clefpb.Project{Id: projID, Name: projID, Dir: projectDir, CoordinatorTool: toolID, MainSessionId: mainID}
	gw.sessionsMeta[mainID] = &clefpb.Session{Id: mainID, ProjectId: projID, WorktreeMode: "direct", ToolId: toolID}
	gw.sessionsMeta[ro1ID] = &clefpb.Session{Id: ro1ID, ProjectId: projID, ParentSessionId: mainID, WorktreeMode: "direct", ToolId: toolID}
	gw.sessionsMeta[ro2ID] = &clefpb.Session{Id: ro2ID, ProjectId: projID, ParentSessionId: mainID, WorktreeMode: "direct", ToolId: toolID}
	gw.sessionsMeta[wtID] = &clefpb.Session{Id: wtID, ProjectId: projID, ParentSessionId: mainID, WorktreeMode: "worktree", WorktreePath: wtDir, ToolId: toolID}
	gw.stateMu.Unlock()
	return mainID, ro1ID, ro2ID, wtID, layout
}

func TestProjectWorkerScopePoolsReadOnlyAndKeepsWritableIsolated(t *testing.T) {
	for _, toolID := range []string{"codex", "qwen", "agy"} {
		t.Run(toolID, func(t *testing.T) {
			gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
			defer func() {
				if err := gw.Close(); err != nil {
					t.Errorf("close gateway: %v", err)
				}
			}()
			proj1Dir := t.TempDir()
			proj2Dir := t.TempDir()
			mainID, ro1ID, ro2ID, wtID, layout := setupReadOnlyPoolFixtures(t, gw, "proj-1", proj1Dir, toolID)
			_, roProj2ID, _, _, _ := setupReadOnlyPoolFixtures(t, gw, "proj-2", proj2Dir, toolID)
			toolLayout := layout.ForTool(toolID)
			snap := gw.cfg.Policy.Snapshot()

			makeTurn := func(sid, workDir, mode string, coord coordRunConfig, target string) adapters.TurnRequest {
				t.Helper()
				req := &clefpb.SendPromptRequest{SessionId: sid, ToolId: toolID, WorkspaceMode: mode}
				turn := adapters.TurnRequest{
					SessionID:          sid,
					ToolID:             toolID,
					BinaryPath:         "/bin/" + toolID,
					WorkDir:            workDir,
					ReadOnly:           mode != "write",
					Env:                map[string]string{},
					WorkerIsolationKey: "initial",
					ExecSpecBase: sandbox.ExecSpec{
						ProfileID:         "default",
						Layout:            toolLayout,
						UserHome:          gw.cfg.UserHome,
						ReadOnlyWorkDir:   mode != "write",
						CoordinatorSocket: coord.SocketPath,
					},
				}
				perm := adapters.RunPermission{Mode: "auto", Target: target, Revision: 1}
				gw.bindProjectWorkerScope(req, coord, &turn)
				projection.ScopeAntigravityWorker(&turn, "", "", filepath.Join(t.TempDir(), "run"), mode, snap)
				perm.ScopeWorker(&turn)
				return turn
			}

			ro1 := makeTurn(ro1ID, proj1Dir, "read", coordRunConfig{}, "t-ro1")
			ro2 := makeTurn(ro2ID, proj1Dir, "read", coordRunConfig{}, "t-ro2")
			wake := makeTurn(mainID, proj1Dir, "read", coordRunConfig{}, "t-wake")
			for name, got := range map[string]adapters.TurnRequest{"ro2": ro2, "wake": wake} {
				if got.WorkerScopeDir != proj1Dir || got.WorkerScopeDir != ro1.WorkerScopeDir ||
					got.WorkerIsolationKey != ro1.WorkerIsolationKey ||
					got.ExecSpecBase.SessionID != "project-ro-proj-1" {
					t.Fatalf("%s diverged from ro1: %+v vs %+v", name, got, ro1)
				}
			}

			wtPath := gw.sessionSnapshot(wtID).GetWorktreePath()
			wtTurn := makeTurn(wtID, wtPath, "write", coordRunConfig{}, "t-wt")
			if wtTurn.WorkerScopeDir != "" || wtTurn.WorkDir != wtPath || wtTurn.WorkerIsolationKey == ro1.WorkerIsolationKey {
				t.Fatalf("writable worktree must stay strictly isolated: %+v", wtTurn)
			}

			coordTurn := makeTurn(mainID, proj1Dir, "coordinate", coordRunConfig{SocketPath: "/tmp/coord.sock", SessionID: mainID, Token: "tok-1"}, "t-coord")
			if !coordTurn.EphemeralWorker || coordTurn.WorkerScopeDir != "" {
				t.Fatalf("coordinator turn must be ephemeral and unpooled: %+v", coordTurn)
			}

			otherProj := makeTurn(roProj2ID, proj2Dir, "read", coordRunConfig{}, "t-proj2")
			if otherProj.WorkerScopeDir == ro1.WorkerScopeDir || otherProj.ExecSpecBase.SessionID == ro1.ExecSpecBase.SessionID {
				t.Fatalf("proj-1 and proj-2 read-only workers must stay isolated")
			}
		})
	}
}

func TestProjectWorkerScopeSkipsClaude(t *testing.T) {
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()
	projDir := t.TempDir()
	_, ro1ID, _, _, layout := setupReadOnlyPoolFixtures(t, gw, "proj-claude", projDir, "claude")
	turn := adapters.TurnRequest{
		SessionID: ro1ID,
		ToolID:    "claude",
		WorkDir:   projDir,
		ReadOnly:  true,
		ExecSpecBase: sandbox.ExecSpec{
			ProfileID:       "default",
			ReadOnlyWorkDir: true,
			Layout:          layout.ForTool("claude"),
		},
	}
	gw.bindProjectWorkerScope(&clefpb.SendPromptRequest{SessionId: ro1ID, ToolId: "claude", WorkspaceMode: "read"}, coordRunConfig{}, &turn)
	if turn.WorkerScopeDir != "" || turn.EphemeralWorker {
		t.Fatalf("expected claude to remain unpooled, got %+v", turn)
	}
}
