package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	maxVerificationEvidenceBytes = 64000
	maxVerificationRound         = 2
)

const emptyDelivery = "No file changes to review"

var errBranchTests = errors.New("branch tests failed")

type verificationRun struct {
	gate              bool
	readOnlyReports   string
	sourceThread      string
	workspaceRevision string
	parent            *clefpb.Session
	wave              persistedPendingWakeup
	repo              string
	script            hooks.ProjectScript
	request           string
	consent           string
	branch            projects.VerificationBranch
}

type reviewBundle struct {
	owners   map[string]string
	patches  []projects.ThreadPatch
	evidence string
}

func (g *Gateway) verificationFor(parent *clefpb.Session, w persistedPendingWakeup) (*verificationRun, error) {
	if w.Reason != wakePolicyAllDone || !strings.HasPrefix(w.WaveID, "run-") || g.cfg.Sessions == nil {
		return nil, nil
	}
	_, repo, err := g.resolveLocalProjectDir(w.ProjectID)
	if err != nil {
		return nil, err
	}
	cfg, err := hooks.LoadProjectConfig(repo)
	if err != nil {
		return nil, err
	}
	script, ok := cfg.FindScript("scripts", "verify")
	if !ok {
		g.publishSystemNotice(parent.GetId(), "no-check-"+w.WaveID, "Configure scripts.verify in solir.yaml to run integration tests.", false)
		return nil, nil
	}
	first := g.cfg.Sessions.History(parent.Id).First.Seq
	events, err := g.cfg.Sessions.Replay(parent.Id, max(0, first-1))
	if err != nil {
		return nil, err
	}
	for _, event := range events {
		if event.BlockID != "blk-u-"+w.WaveID {
			continue
		}
		request := envelopeToStreamBlock(event, parent.GetToolId())
		if request.GetRole() != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER {
			continue
		}
		submission, err := g.verificationSubmission(parent, w.WaveID, event)
		if err != nil {
			return nil, err
		}
		return &verificationRun{parent: parent, wave: w, gate: cfg.RequireQualityGate, consent: submission.VerifyScriptSHA256, repo: repo, request: fallbackStr(submission.ThreadRequest, request.GetContent()), script: script, branch: newVerificationBranch()}, nil
	}
	return nil, nil
}

type verificationRequest struct{ VerifyScriptSHA256, ThreadRequest string }

func (g *Gateway) verificationSubmission(parent *clefpb.Session, run string, event sessionlog.EventEnvelope) (verificationRequest, error) {
	var submission verificationRequest
	if err := json.Unmarshal(event.Payload, &submission); err != nil {
		return verificationRequest{}, err
	}
	if submission.ThreadRequest == "" {
		return submission, nil
	}
	history := g.cfg.Sessions.History(parent.Id)
	receiver := g.receiver(&clefpb.SendPromptRequest{SessionId: parent.Id, ToolId: parent.ToolId})
	if !reviewedReceiver(history, event, receiver) || event.Run.ID != run || event.Run.Mode != startThreadsMode {
		return verificationRequest{}, errors.New("approved request changed")
	}
	return submission, nil
}

func newVerificationBranch() projects.VerificationBranch {
	return projects.VerificationBranch{Name: fmt.Sprintf("feature/solir-verify-%d", time.Now().UnixNano())}
}

func (g *Gateway) checkEditRun(s threadCompletionSummary) error {
	if s.RunID != "" && g.runSnapshot(s.ThreadID).GetRunId() != s.RunID {
		return errors.New("another run replaced the approved edit")
	}
	return nil
}

func (g *Gateway) verificationThread(v *verificationRun, s threadCompletionSummary) (*clefpb.Session, error) {
	if s.Status != sessionlog.RunDone || s.Error != "" {
		return nil, fmt.Errorf("thread %s not ready: %s", s.Title, s.Error)
	}
	if err := g.checkEditRun(s); err != nil {
		return nil, err
	}
	return g.reviewableThread(v, s.ThreadID, v.parent.GetId())
}

func (g *Gateway) reviewableThread(v *verificationRun, id, parent string) (*clefpb.Session, error) {
	child, err := g.activeSession(id)
	if err != nil {
		return nil, err
	}
	if child.GetProjectId() != v.wave.ProjectID || child.GetParentSessionId() != parent || child.GetBaselineMode() != "head" || child.GetBaselineRevision() == "" {
		return nil, errors.New("verification requires independent threads from the same project HEAD")
	}
	if g.threadBusy(id) {
		return nil, errors.New("finish the thread before verification")
	}
	if err = g.validateWorkspaceLocation(child); err != nil {
		return nil, err
	}
	return child, v.checkBase(child)
}

func (g *Gateway) threadBusy(id string) bool {
	status := g.sessionStatus(id)
	return g.turnInProgress(id) || status == sessionlog.RunRunning || status == runWaitingApproval
}

func (v *verificationRun) checkBase(child *clefpb.Session) error {
	if v.branch.Head == "" {
		v.branch.Head = child.GetOriginHead()
		v.branch.Target = child.GetOriginBranch()
	}
	if child.GetOriginHead() != v.branch.Head || child.GetOriginBranch() != v.branch.Target {
		return errors.New("thread bases differ")
	}
	return nil
}

func (g *Gateway) collectReview(ctx context.Context, v *verificationRun) (reviewBundle, error) {
	if v.manualVerification() {
		return g.branchReview(ctx, v)
	}
	b := reviewBundle{owners: map[string]string{}}
	var evidence strings.Builder
	evidence.WriteString(v.readOnlyReports)
	for _, s := range v.wave.Summaries {
		child, err := g.verificationThread(v, s)
		if err != nil {
			return b, err
		}
		patch, err := projects.SnapshotThread(ctx, child.GetWorktreePath(), child.GetBaseCommit())
		if err != nil {
			return b, err
		}
		for _, p := range patch.Paths {
			if b.owners[p] != "" {
				return b, fmt.Errorf("overlapping edits: %s", p)
			}
			b.owners[p] = s.ThreadID
		}
		b.patches = append(b.patches, patch)
		report, err := json.Marshal(s)
		if err != nil {
			return b, err
		}
		fmt.Fprintf(&evidence, "\n%s\n%s", report, patch.Diff)
		if evidence.Len() > maxVerificationEvidenceBytes {
			return b, errors.New("batch exceeds complete review budget")
		}
	}
	b.evidence = g.scrubber.ScrubString(evidence.String())
	return b, nil
}

func (v *verificationRun) emptyThread() string {
	if v.manualVerification() {
		return ""
	}
	var id string
	for _, s := range v.wave.Summaries {
		if s.Status == runBlocked && s.Error == emptyDelivery && len(s.ChangedFiles) == 0 {
			id = s.ThreadID
			continue
		}
		if s.Status != sessionlog.RunDone || s.Error != "" {
			return ""
		}
	}
	return id
}

func (g *Gateway) retryEmpty(ctx context.Context, v *verificationRun) error {
	seen := map[string]bool{}
	for len(seen) < len(v.wave.Summaries) {
		id := v.emptyThread()
		if id == "" || seen[id] {
			break
		}
		seen[id] = true
		if err := g.returnToThread(ctx, v, id, emptyDelivery); err != nil {
			return err
		}
	}
	return nil
}

func (g *Gateway) verifyDispatchedWave(ctx context.Context, v *verificationRun) error {
	id := v.parent.GetId()
	if _, busy := g.admissions.LoadOrStore(id, struct{}{}); busy {
		return errors.New("another turn is being prepared")
	}
	defer g.admissions.Delete(id)
	targets, err := g.reviewedWaveTargets(v.parent, v.wave)
	if err != nil {
		return err
	}
	if len(targets) != 0 {
		if _, _, err := g.proposalReports(v.wave, targets); err != nil {
			return err
		}
	}
	return g.verifyWave(ctx, v)
}

func (g *Gateway) verifyWave(ctx context.Context, v *verificationRun) error {
	g.clearVerifiedChange(v.parent.GetId())
	if err := g.retryEmpty(ctx, v); err != nil {
		return err
	}
	for round := 0; round <= maxVerificationRound; round++ {
		b, err := g.collectReview(ctx, v)
		if err != nil {
			return err
		}
		if round == 0 {
			if err = g.authorizeVerification(ctx, v); err != nil {
				return err
			}
		}
		owner, feedback, err := g.verifyRound(ctx, v, b)
		if err != nil {
			return err
		}
		if err = ctx.Err(); err != nil {
			return err
		}
		if owner == "" {
			return g.offerVerifiedMerge(ctx, v, b)
		}
		if round == maxVerificationRound {
			return errors.New("verification still failing after two repairs")
		}
		if err = g.returnToThread(ctx, v, owner, feedback); err != nil {
			return err
		}
	}
	return errors.New("verification incomplete")
}

func (g *Gateway) verifyRound(ctx context.Context, v *verificationRun, b reviewBundle) (string, string, error) {
	owner, review, err := g.reviewBundle(ctx, v, b, "")
	if err != nil || owner != "" {
		return owner, review, err
	}
	r, err := g.runBatchChecks(ctx, v, b.patches)
	if err != nil {
		return "", "", err
	}
	if r.GetExitCode() == 0 {
		return "", "", nil
	}
	output := truncateOutputTail(r.GetStdout()+"\n"+r.GetStderr(), 3000)
	g.publishSystemNotice(v.parent.GetId(), "fail-"+v.branch.Commit, fmt.Sprintf("verify · exit %d\n%s", r.GetExitCode(), output), true)
	if v.manualVerification() {
		return "", "", errBranchTests
	}
	if r.GetExitCode() < 0 || output == "" {
		return "", "", errors.New("verification unavailable")
	}
	if id := failureOwner(b.owners, output); id != "" {
		return id, output, nil
	}
	owner, review, err = g.reviewBundle(ctx, v, b, output)
	return owner, review + "\n" + output, err
}

func (g *Gateway) offerVerifiedMerge(ctx context.Context, v *verificationRun, b reviewBundle) error {
	current, err := g.collectReview(ctx, v)
	if err != nil {
		return err
	}
	if !slices.EqualFunc(b.patches, current.patches, func(a, c projects.ThreadPatch) bool { return a.Diff == c.Diff }) {
		return errors.New("thread edits changed during verification")
	}
	var files []string
	for _, patch := range b.patches {
		files = append(files, patch.Paths...)
	}
	g.verificationMu.Lock()
	defer g.verificationMu.Unlock()
	if err = ctx.Err(); err != nil {
		return err
	}
	if err = checkVerifiedWorkspace(ctx, v.repo, v.checkLabel(), v.workspaceRevision); err != nil {
		return err
	}
	if err = v.branch.CheckRevision(ctx, v.repo); err != nil {
		return err
	}
	g.updateVerifiedChange(v.parent.GetId(), &clefpb.VerifiedChange{Branch: v.branch.Name, Commit: v.branch.Commit, TargetHead: v.branch.Head, TargetBranch: v.branch.Target, Files: files, Check: v.checkLabel(), WorkspaceRevision: v.workspaceRevision})
	return nil
}

func (g *Gateway) runVerificationScript(ctx context.Context, v *verificationRun, patches []projects.ThreadPatch) (*clefpb.ProjectConfigRunScriptResponse, error) {
	dir, err := os.MkdirTemp("", "solir-verify-")
	if err != nil {
		return nil, err
	}
	defer func() {
		if e := os.RemoveAll(dir); e != nil {
			slog.Warn("remove verification scratch directory", "err", e)
		}
	}()
	if err = checkVerificationCommand(v.repo, v.checkLabel()); err != nil {
		return nil, err
	}
	layout, err := sandbox.NewLayout(filepath.Join(dir, "sandbox"))
	if err != nil {
		return nil, err
	}
	checkout := filepath.Join(dir, "checkout")
	if err = os.Mkdir(checkout, 0700); err != nil {
		return nil, err
	}
	if err = v.checkout(ctx, checkout, patches); err != nil {
		return nil, err
	}
	g.publishSystemNotice(v.parent.GetId(), "test-"+v.branch.Commit, fmt.Sprintf("%s · %s · %s", v.branch.Name, v.branch.Commit[:10], v.script.Name), false)
	return g.executeTrustedProjectScript(ctx, v.wave.ProjectID, v.wave.WaveID, checkout, v.script, layout, true)
}

func (g *Gateway) runBatchChecks(ctx context.Context, v *verificationRun, patches []projects.ThreadPatch) (*clefpb.ProjectConfigRunScriptResponse, error) {
	r, err := g.runVerificationScript(ctx, v, patches)
	if err != nil {
		return nil, err
	}
	if r.GetBlockedUntrusted() {
		return nil, errors.New("verification script not trusted")
	}
	if r.GetExitCode() != 0 || !v.gate {
		return r, nil
	}
	g.publishSystemNotice(v.parent.GetId(), "quality-"+v.branch.Commit, "Quality gate · "+v.branch.Commit[:10], false)
	return g.runQualityGate(ctx, v)
}
