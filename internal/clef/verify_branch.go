package clef

import (
	"context"
	"errors"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func (g *Gateway) executeSubmittedTurn(ctx context.Context, conn *peerConn, run string, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
	if req.WorkspaceMode == startThreadsMode {
		execution := proto.CloneOf(req)
		execution.WorkspaceMode = "coordinate"
		return g.performAgentTurn(ctx, conn, run, execution, false)
	}
	args := strings.Fields(req.GetPrompt())
	if req.WorkspaceMode == proposeMode || turnGoal(ctx).instruction != "" || len(args) == 0 || args[0] != "/verify" {
		if _, err := g.activeSession(req.SessionId); err != nil {
			return parsedCLIOutput{}, err
		}
		return g.performAgentTurn(ctx, conn, run, req, false)
	}
	err := g.verifyExistingBranch(ctx, conn, run, req, args[1:])
	if err != nil && !errors.Is(err, errBranchTests) {
		g.publishSystemNotice(req.SessionId, "verify-"+run, err.Error(), true)
	}
	return parsedCLIOutput{}, err
}

func (g *Gateway) verifyExistingBranch(ctx context.Context, conn *peerConn, run string, req *clefpb.SendPromptRequest, args []string) error {
	if err := requireLocalIPCPeer(conn, "verification requires local host"); err != nil {
		return err
	}
	parent, err := g.activeSession(req.GetSessionId())
	if err != nil {
		return err
	}
	if !g.isProjectMainChatSession(parent) || len(args) > maxVerifyArguments || req.GetWorkspaceMode() == "discuss" {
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
	v := &verificationRun{parent: parent, wave: orchestration.Wake{ParentSessionID: parent.GetId(), ProjectID: pid, WaveID: run}, repo: repo, script: script, gate: cfg.RequireQualityGate, consent: req.GetVerifyScriptSha256(), request: "Review this existing branch for correctness, scope and regressions. No worker threads are attached. If a fix is needed, explain and end with BLOCK."}
	if err = g.selectVerificationSource(ctx, v, name); err != nil {
		return err
	}
	return g.verifyWave(ctx, v)
}

func (g *Gateway) selectVerificationSource(ctx context.Context, v *verificationRun, name string) error {
	if name != "" {
		g.stateMu.RLock()
		for id, s := range g.sessionsMeta {
			if s.GetProjectId() == v.wave.ProjectID && !s.GetArchived() && s.GetWorktreeMode() == "worktree" && s.GetBranch() == name {
				v.sourceThread = id
				break
			}
		}
		g.stateMu.RUnlock()
	}
	if v.sourceThread != "" {
		v.branch = newVerificationBranch()
		return nil
	}
	branch, err := projects.FindVerification(ctx, v.repo, name)
	v.branch = branch
	return err
}

func (g *Gateway) manualThreadReview(ctx context.Context, v *verificationRun) (reviewBundle, error) {
	s, err := g.reviewableThread(v, v.sourceThread, "")
	if err != nil {
		return reviewBundle{}, err
	}
	run := g.reviewRunForRoot(s)
	if g.isProjectMainChatSession(s) || run.GetRunId() == "" || run.GetStatus() != sessionlog.RunDone || g.sessionStatus(run.GetSessionId()) != sessionlog.RunDone {
		return reviewBundle{}, errors.New("verification requires a completed independent thread")
	}
	patch, err := projects.ReviewThread(ctx, s.GetWorktreePath(), s.GetBaseCommit())
	if err != nil {
		return reviewBundle{}, err
	}
	return reviewBundle{
		patches: []projects.ThreadPatch{patch}, sources: []*clefpb.VerificationSource{verificationSource(s, run.GetRunId(), patch)},
		evidence: g.scrubber.ScrubString(s.GetBranch() + "\n" + patch.Diff),
	}, nil
}

func (v *verificationRun) manualVerification() bool {
	return len(v.wave.Summaries) == 0
}

func (g *Gateway) branchReview(ctx context.Context, v *verificationRun) (reviewBundle, error) {
	if v.sourceThread != "" {
		return g.manualThreadReview(ctx, v)
	}
	patch, err := v.branch.ReviewPatch(ctx, v.repo)
	if err != nil {
		return reviewBundle{}, err
	}
	evidence := v.branch.Name + " " + v.branch.Commit + "\n" + patch.Diff
	return reviewBundle{patches: []projects.ThreadPatch{patch}, evidence: g.scrubber.ScrubString(evidence)}, nil
}

func (v *verificationRun) checkout(ctx context.Context, dir string, patches []projects.ThreadPatch) error {
	if v.manualVerification() && v.sourceThread == "" {
		return v.branch.Checkout(ctx, v.repo, dir)
	}
	return v.branch.Assemble(ctx, v.repo, dir, patches)
}
