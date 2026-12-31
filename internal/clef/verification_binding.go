package clef

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func verificationSource(s *clefpb.Session, run string, patch projects.ThreadPatch) *clefpb.VerificationSource {
	return &clefpb.VerificationSource{
		ThreadId: s.GetId(), RunId: run, BaselineRevision: s.GetBaselineRevision(),
		PatchSha256: fmt.Sprintf("%x", sha256.Sum256([]byte(patch.Diff))), ReviewRevision: patch.ReviewRevision,
	}
}

func sameVerificationSources(a, b []*clefpb.VerificationSource) bool {
	return slices.EqualFunc(a, b, func(x, y *clefpb.VerificationSource) bool { return proto.Equal(x, y) })
}

func (b reviewBundle) sourceFor(id string) *clefpb.VerificationSource {
	for _, source := range b.sources {
		if source.ThreadId == id {
			return source
		}
	}
	return nil
}

func checkReviewSnapshot(ctx context.Context, child *clefpb.Session, expected *clefpb.VerificationSource) error {
	if expected == nil {
		current, err := projects.ReadReviewVersion(ctx, child.GetWorktreePath(), child.GetBaseCommit())
		if err != nil {
			return err
		}
		if current.Status.HeadSHA != child.GetBaseCommit() || len(current.Status.Files) != 0 {
			return errors.New("empty delivery changed before retry")
		}
		return nil
	}
	patch, err := projects.ReviewThread(ctx, child.GetWorktreePath(), child.GetBaseCommit())
	if err != nil {
		return err
	}
	if !proto.Equal(expected, verificationSource(child, expected.RunId, patch)) {
		return errors.New("reviewed edits changed. Run /verify again")
	}
	return nil
}

func (g *Gateway) holdVerificationSources(sources []*clefpb.VerificationSource) (func(), error) {
	held := 0
	release := func() {
		for _, source := range sources[:held] {
			g.admissions.Delete(source.GetThreadId())
		}
	}
	for _, source := range sources {
		if source.GetThreadId() == "" || source.GetRunId() == "" || source.GetBaselineRevision() == "" || source.GetPatchSha256() == "" || source.GetReviewRevision() == "" {
			release()
			return nil, errors.New("missing verification source")
		}
		if _, busy := g.admissions.LoadOrStore(source.ThreadId, struct{}{}); busy {
			release()
			return nil, errors.New("another action is using a verified thread")
		}
		held++
	}
	return release, nil
}

func (g *Gateway) checkVerificationOrigin(parent *clefpb.Session, run string, manual bool) error {
	current := g.sessionSnapshot(parent.GetId())
	if run == "" || parent == nil || current == nil || !g.localCoordinator(current) || current.ProjectId != parent.ProjectId || current.Epoch != parent.Epoch {
		return errors.New("missing or expired verification request")
	}
	history := g.cfg.Sessions.History(current.Id)
	events, err := g.cfg.Sessions.Replay(current.Id, max(0, history.First.Seq-1))
	if err != nil {
		return err
	}
	receiver := g.receiver(&clefpb.SendPromptRequest{SessionId: current.Id, ToolId: parent.ToolId})
	return matchVerificationOrigin(events, history, current.Epoch, receiver, run, manual)
}

func matchVerificationOrigin(events []sessionlog.EventEnvelope, history sessionlog.ThreadHistory, epoch int64, receiver, run string, manual bool) error {
	for _, event := range slices.Backward(events) {
		if event.Type != sessionlog.EventChatPrompt || event.Run == nil {
			continue
		}
		if event.Run.ID != run && (verificationRequestMatches(event, false) || verificationRequestMatches(event, true)) {
			return errors.New("a newer verification request superseded this result")
		}
		if event.BlockID != "blk-u-"+run || event.Run.ID != run {
			continue
		}
		if !reviewedReceiver(history, event, receiver) || event.Epoch != epoch || !verificationRequestMatches(event, manual) {
			break
		}
		return nil
	}
	return errors.New("verification request changed. Run /verify again")
}

func verificationRequestMatches(event sessionlog.EventEnvelope, manual bool) bool {
	block := envelopeToStreamBlock(event, event.Run.Tool)
	if block.GetRole() != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER {
		return false
	}
	branch, batch := verificationIntent(event.Run.Mode, block.GetContent(), block.GetMeta().GetPhase())
	if manual {
		return branch
	}
	return batch
}

const maxVerifyArguments = 1

func verificationIntent(mode, prompt, phase string) (branch, batch bool) {
	if mode == proposeMode || mode == "discuss" || phase == phaseGoalStart || phase == phaseGoalContinuation {
		return false, false
	}
	if mode == startThreadsMode {
		return false, true
	}
	args := strings.Fields(prompt)
	if len(args) > 0 && args[0] == "/verify" {
		return len(args)-1 <= maxVerifyArguments, false
	}
	return false, mode == "coordinate"
}

func matchReviewVersion(ctx context.Context, child *clefpb.Session, source *clefpb.VerificationSource) error {
	if source.GetReviewRevision() == "" || source.GetPatchSha256() == "" || source.GetBaselineRevision() != child.GetBaselineRevision() {
		return errors.New("incomplete review identity")
	}
	live, err := projects.ReadReviewVersion(ctx, child.WorktreePath, child.BaseCommit)
	if err != nil {
		return err
	}
	if source.ReviewRevision != live.Revision {
		return errors.New("review version changed")
	}
	return nil
}

type reviewCheck func(context.Context, *clefpb.Session, *clefpb.VerificationSource) error

func (g *Gateway) checkVerificationSources(ctx context.Context, parent *clefpb.Session, change *clefpb.VerifiedChange, branch projects.VerificationBranch, check reviewCheck) error {
	if err := g.checkVerificationOrigin(parent, change.GetVerificationRunId(), change.GetManualBranch()); err != nil {
		return err
	}
	sources := change.GetSources()
	if (change.GetManualBranch() && len(sources) > 1) || (!change.GetManualBranch() && len(sources) == 0) {
		return errors.New("incomplete verification sources")
	}
	parentID := parent.GetId()
	if change.GetManualBranch() {
		parentID = ""
	}
	v := &verificationRun{branch: branch, wave: orchestration.Wake{ProjectID: parent.GetProjectId()}}
	for _, source := range sources {
		if err := g.checkEditRun(orchestration.Summary{ThreadID: source.ThreadId, RunID: source.RunId}); err != nil {
			return err
		}
		child, err := g.reviewableThread(v, source.ThreadId, parentID)
		if err != nil {
			return err
		}
		if err = check(ctx, child, source); err != nil {
			return err
		}
	}
	return nil
}
