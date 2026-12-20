package clef

import (
	"context"
	"errors"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func (g *Gateway) executeSubmittedTurn(ctx context.Context, conn *peerConn, run string, req *clefpb.SendPromptRequest) error {
	args := strings.Fields(req.GetPrompt())
	if len(args) == 0 || args[0] != "/verify" {
		return g.executeAgentTurn(ctx, conn, run, req)
	}
	err := g.verifyExistingBranch(ctx, conn, run, req, args[1:])
	if err != nil {
		id := req.GetSessionId()
		if !errors.Is(err, errBranchTests) {
			g.publishSystemNotice(id, "verify-"+run, err.Error(), true)
		}
		if !g.threadBusy(id) {
			return err
		}
		g.setSessionRunStatus(id, "failed")
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, id, &clefpb.TurnEvent{SessionId: id, RunId: run, Error: err.Error(), Status: "failed"})
	}
	return err
}

func (g *Gateway) verifyExistingBranch(ctx context.Context, conn *peerConn, run string, req *clefpb.SendPromptRequest, args []string) error {
	if err := requireLocalIPCPeer(conn, "verification requires local host"); err != nil {
		return err
	}
	parent, err := g.activeSession(req.GetSessionId())
	if err != nil {
		return err
	}
	if !g.isProjectMainChatSession(parent) || len(args) > 1 || req.GetWorkspaceMode() == "discuss" {
		return errors.New("use /verify [branch] in the project coordinator with project access")
	}
	pid, repo, err := g.resolveLocalProjectDir(parent.GetProjectId())
	if err != nil {
		return err
	}
	name := ""
	if len(args) == 1 {
		name = args[0]
	}
	branch, err := projects.FindVerification(ctx, repo, name)
	if err != nil {
		return err
	}
	cfg, err := hooks.LoadProjectConfig(repo)
	if err != nil {
		return err
	}
	script, ok := cfg.FindScript("scripts", "verify")
	if !ok {
		return errors.New("configure scripts.verify in solir.yaml to test this branch")
	}
	parent.ToolId = req.GetToolId()
	parent.Model = req.GetModel()
	parent.Effort = req.GetEffort()
	v := &verificationRun{parent: parent, wave: persistedPendingWakeup{ParentSessionID: parent.GetId(), ProjectID: pid, WaveID: run}, repo: repo, script: script, gate: cfg.RequireQualityGate, consent: req.GetVerifyScriptSha256(), branch: branch, request: "Review this existing branch for correctness, scope and regressions. No worker threads are attached. If a fix is needed, explain and end with BLOCK."}
	return g.verifyWave(ctx, v)
}

func (v *verificationRun) existingBranch() bool {
	return len(v.wave.Summaries) == 0
}

func (g *Gateway) branchReview(ctx context.Context, v *verificationRun) (reviewBundle, error) {
	patch, err := v.branch.ReviewPatch(ctx, v.repo)
	if err != nil {
		return reviewBundle{}, err
	}
	evidence := v.branch.Name + " " + v.branch.Commit + "\n" + patch.Diff
	return reviewBundle{patches: []projects.ThreadPatch{patch}, evidence: g.scrubber.ScrubString(evidence)}, nil
}

func (v *verificationRun) checkout(ctx context.Context, dir string, patches []projects.ThreadPatch) error {
	if v.existingBranch() {
		return v.branch.Checkout(ctx, v.repo, dir)
	}
	return v.branch.Assemble(ctx, v.repo, dir, patches)
}
