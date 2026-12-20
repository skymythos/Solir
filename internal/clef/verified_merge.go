package clef

import (
	"context"
	"errors"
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
	if v == nil || in.GetVerifiedCommit() == "" || in.GetVerifiedCommit() != v.GetCommit() || !g.isProjectMainChatSession(parent) {
		return nil, &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, Reason: "WORKSPACE_PROTECTED", I18NKey: "err.unsupported_op", Detail: "current verified commit required"}
	}
	_, repo, err := g.resolveLocalProjectDir(parent.GetProjectId())
	if err != nil {
		return nil, err
	}
	if err = checkVerifiedWorkspace(ctx, repo, v.GetCheck(), v.GetWorkspaceRevision()); err != nil {
		return nil, err
	}
	branch := projects.VerificationBranch{Name: v.GetBranch(), Commit: v.GetCommit(), Head: v.GetTargetHead(), Target: v.GetTargetBranch()}
	if err = branch.Merge(ctx, repo); err != nil {
		return nil, err
	}
	g.updateVerifiedChange(parent.GetId(), nil)
	g.publishSystemNotice(parent.GetId(), "merged-"+v.GetCommit(), v.GetCommit()[:10]+" -> "+v.GetTargetBranch()+"\n"+strings.Join(v.GetFiles(), "\n"), false)
	return &clefpb.MergeSessionResponse{SessionId: parent.GetId(), Merged: true, TargetBranch: v.GetTargetBranch()}, nil
}

func checkVerifiedWorkspace(ctx context.Context, repo, expected, revision string) error {
	gate, err := verificationGate(repo, expected)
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

func checkVerificationCommand(repo, expected string) error {
	_, err := verificationGate(repo, expected)
	return err
}

func verificationGate(repo, expected string) (bool, error) {
	cfg, err := hooks.LoadProjectConfig(repo)
	if err != nil {
		return false, err
	}
	current, ok := cfg.FindScript("scripts", "verify")
	v := verificationRun{script: current, gate: cfg.RequireQualityGate}
	if !ok || expected == "" || v.checkLabel() != expected {
		return false, errors.New("verification command changed; run /verify again")
	}
	return cfg.RequireQualityGate, nil
}

func (g *Gateway) clearVerifiedChange(id string) {
	g.verificationMu.Lock()
	defer g.verificationMu.Unlock()
	g.updateVerifiedChange(id, nil)
}

func (g *Gateway) updateVerifiedChange(id string, v *clefpb.VerifiedChange) {
	g.stateMu.Lock()
	s := g.sessionsMeta[id]
	if s == nil || proto.Equal(s.GetVerifiedChange(), v) {
		g.stateMu.Unlock()
		return
	}
	next := proto.CloneOf(s)
	next.VerifiedChange = v
	next.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	g.sessionsMeta[id] = next
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, id, next)
}
