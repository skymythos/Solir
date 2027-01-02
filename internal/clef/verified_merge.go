package clef

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"google.golang.org/protobuf/proto"
)

func (g *Gateway) opSessionMerge(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "verified merge requires local confirmation"); err != nil {
		return nil, err
	}
	var in clefpb.MergeSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if _, busy := g.admissions.LoadOrStore(in.GetSessionId(), struct{}{}); busy {
		return nil, errors.New("another coordinator action is being prepared")
	}
	defer g.admissions.Delete(in.GetSessionId())
	return g.mergeVerifiedCandidate(ctx, &in)
}

func (g *Gateway) mergeVerifiedCandidate(ctx context.Context, in *clefpb.MergeSessionRequest) (proto.Message, error) {
	g.verificationMu.Lock()
	defer g.verificationMu.Unlock()
	parent, err := g.activeSession(in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if g.turnInProgress(parent.GetId()) {
		return nil, errors.New("wait for the current coordinator turn to finish")
	}
	v := parent.GetVerifiedChange()
	if g.isSparseVerifiedMerge(parent, v) {
		return g.mergeSparseVerifiedChange(ctx, parent, v, in.GetVerifiedCommit())
	}
	if v == nil || !matchesVerification(v, in) || !g.isProjectMainChatSession(parent) {
		return nil, &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, Reason: "WORKSPACE_PROTECTED", I18NKey: "err.unsupported_op", Detail: "current verified commit required"}
	}
	_, repo, err := g.resolveLocalProjectDir(parent.GetProjectId())
	if err != nil {
		return nil, err
	}
	release, err := g.holdVerificationSources(v.GetSources())
	if err != nil {
		return nil, err
	}
	defer release()
	branch := verifiedBranch(v)
	if err = g.checkVerificationSources(ctx, parent, v, branch, checkReviewSnapshot); err != nil {
		return nil, err
	}
	if err = checkVerifiedWorkspace(ctx, repo, v.GetCheck(), v.GetVerifyScriptSha256(), v.GetWorkspaceRevision()); err != nil {
		return nil, err
	}
	if err = branch.Merge(ctx, repo); err != nil {
		return nil, err
	}
	g.retireVerifiedChange(parent.GetId())
	g.publishSystemNotice(parent.GetId(), "merged-"+v.GetVerificationRunId()+"-"+v.GetCommit(), v.GetCommit()[:10]+" -> "+v.GetTargetBranch()+"\n"+strings.Join(v.GetFiles(), "\n"), false)
	return &clefpb.MergeSessionResponse{SessionId: parent.GetId(), Merged: true, TargetBranch: v.GetTargetBranch()}, nil
}

func checkVerifiedWorkspace(ctx context.Context, repo, expected, digest, revision string) error {
	gate, err := verificationGate(repo, expected, digest)
	if err != nil {
		return err
	}
	if !gate {
		return nil
	}
	current, err := projects.InspectBaseline(ctx, repo)
	if err != nil {
		return err
	}
	if revision != current.Revision {
		return errors.New("project files changed since verification; run /verify again")
	}
	return nil
}

func verificationGate(repo, expected, digest string) (bool, error) {
	if digest == "" {
		return false, errors.New("missing verification script identity")
	}
	cfg, err := hooks.LoadProjectConfig(repo)
	if err != nil {
		return false, err
	}
	current, ok := cfg.FindScript("scripts", "verify")
	v := verificationRun{script: current, gate: cfg.RequireQualityGate}
	if !ok || expected == "" || v.checkLabel() != expected || digest != current.ContentSHA256 {
		return false, errors.New("verification command changed. Run /verify again")
	}
	return cfg.RequireQualityGate, nil
}

func (g *Gateway) clearVerifiedChange(id string) {
	g.verificationMu.Lock()
	defer g.verificationMu.Unlock()
	g.retireVerifiedChange(id)
}

func (g *Gateway) retireVerifiedChange(id string) {
	if err := g.updateVerifiedChange(id, nil); err != nil {
		slog.Error("persist verification retirement", "session", id, "err", err)
	}
}

func (g *Gateway) updateVerifiedChange(id string, v *clefpb.VerifiedChange) error {
	next, err := g.persistVerifiedChange(id, v)
	if next != nil {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, id, g.sessionSnapshot(id))
	}
	return err
}

func (g *Gateway) persistVerifiedChange(id string, v *clefpb.VerifiedChange) (*clefpb.Session, error) {
	g.persistMu.Lock()
	defer g.persistMu.Unlock()
	g.stateMu.RLock()
	current := g.sessionsMeta[id]
	same := proto.Equal(current.GetVerifiedChange(), v)
	g.stateMu.RUnlock()
	if same {
		return nil, nil
	}
	payload := g.snapshotPersistPayload()
	index := slices.IndexFunc(payload.Sessions, func(s *clefpb.Session) bool { return s.Id == id && !s.Archived })
	if index < 0 {
		return nil, errors.New("verification session no longer available")
	}
	staged := payload.Sessions[index]
	staged.VerifiedChange = proto.CloneOf(v)
	staged.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	err := g.writePersistedPayloadLocked(payload)
	if err != nil && v != nil {
		return nil, err
	}
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	latest := g.sessionsMeta[id]
	if latest == nil || latest.Archived {
		return nil, errors.New("verification session changed")
	}
	next := proto.CloneOf(latest)
	next.VerifiedChange = staged.VerifiedChange
	next.UpdatedAt = staged.UpdatedAt
	g.sessionsMeta[id] = next
	return next, err
}

func matchesVerification(v *clefpb.VerifiedChange, in *clefpb.MergeSessionRequest) bool {
	return in.VerificationRunId != "" && in.VerificationRunId == v.GetVerificationRunId() && in.VerifiedCommit != "" && in.VerifiedCommit == v.GetCommit()
}

func verifiedBranch(v *clefpb.VerifiedChange) projects.VerificationBranch {
	return projects.VerificationBranch{Name: v.Branch, Commit: v.Commit, Head: v.TargetHead, Target: v.TargetBranch}
}

func (g *Gateway) currentVerifiedCommit(ctx context.Context, conn *peerConn, pid, repo, run string) string {
	if run == "" || conn == nil || !isLocalIPCTransport(conn.peer.Transport) {
		return ""
	}
	parent := g.sessionSnapshot(g.projectSnapshot(pid).GetMainSessionId())
	v := parent.GetVerifiedChange()
	if v == nil || v.VerificationRunId != run || !g.localCoordinator(parent) || parent.GetProjectId() != pid {
		return ""
	}
	branch := verifiedBranch(v)
	if g.checkVerificationSources(ctx, parent, v, branch, matchReviewVersion) != nil || checkVerifiedWorkspace(ctx, repo, v.Check, v.VerifyScriptSha256, v.WorkspaceRevision) != nil || branch.CheckMerge(ctx, repo) != nil {
		return ""
	}
	if !proto.Equal(v, g.sessionSnapshot(parent.GetId()).GetVerifiedChange()) {
		return ""
	}
	return v.Commit
}
