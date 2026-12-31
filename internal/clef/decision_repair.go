package clef

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	gh "github.com/SkyMythos-ai/skybot/internal/plugins/github"
)

var errRepairStale = errors.New("the pull request, workspace or local repair permission changed")

type repairAuthorization struct {
	bound                                            *clefpb.MaasRepairGrant
	peer                                             *peerConn
	owner, project, dir, run, identity, coordination string
	permission                                       agentRun
	credential                                       uint64
}

func (a *repairAuthorization) connected() bool {
	if a == nil || a.peer == nil || !isLocalIPCTransport(a.peer.peer.Transport) {
		return false
	}
	select {
	case <-a.peer.disconnected:
		return false
	default:
		return true
	}
}

func (g *Gateway) dropPeerRepairs(peer *peerConn) {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	for project, grant := range g.decisions.grants {
		if grant == nil || grant.peer == peer {
			delete(g.decisions.grants, project)
		}
	}
}

func (d *decisionRuntime) replaceGrant(project string, a *repairAuthorization) {
	if project == "" {
		d.grants = nil
		return
	}
	delete(d.grants, project)
	if a == nil || !a.connected() {
		return
	}
	if d.grants == nil {
		d.grants = make(map[string]*repairAuthorization)
	}
	d.grants[project] = a
}

func (g *Gateway) repairDirectory(child *clefpb.Session) (string, error) {
	if child.WorktreeMode == "worktree" && child.WorkspaceId == "" && child.BaselineRevision != "" {
		return g.resolveWritableSessionDir(child.ProjectId, child.Id)
	}
	if child.WorktreeMode != "linked" || child.WorkspaceId == "" || child.WorkspaceId != workspaceOwnerID(g.sessionSnapshot(child.ParentSessionId)) {
		return "", errRepairStale
	}
	owner := g.sessionSnapshot(child.WorkspaceId)
	if owner.GetWorktreeMode() != "worktree" || owner.GetWorktreePath() == "" || owner.GetBaselineRevision() == "" {
		return "", errRepairStale
	}
	return g.workspaceRootDir(child)
}

func (g *Gateway) repairLimits(project string) (string, bool) {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	l := g.limitsFor(&g.ledger, project)
	return g.ledger.Revision(project), !g.ledger.Manual(project) && l.Repairs > 0 && l.Concurrency > 0
}

func (g *Gateway) prepareRepairGrant(conn *peerConn, project string, next models.Preferences, b *clefpb.MaasRepairGrant) (*repairAuthorization, error) {
	if b == nil {
		return nil, nil
	}
	if project == "" || next.Route(project, models.PRReview).Mode != models.Active {
		return nil, errors.New("a one-time repair requires an active project PR policy")
	}
	rule := next.Route(project, models.PRReview)
	return g.authorizeWatchedRepair(conn, project, b, rule.Provider)
}

func (g *Gateway) authorizeWatchedRepair(conn *peerConn, project string, b *clefpb.MaasRepairGrant, provider string) (*repairAuthorization, error) {
	child := g.sessionSnapshot(b.SessionId)
	if child == nil || child.LatestRun == nil || child.ProjectId != project || !g.watchedWriter(child, b.SessionId, b.Url, b.HeadSha) {
		return nil, errRepairStale
	}
	if _, err := g.reviewedRunEvent(child.Id, child.LatestRun.RunId, "write", child.ToolId); err != nil {
		return nil, errRepairStale
	}
	parent := g.sessionSnapshot(child.ParentSessionId)
	revision, ok := g.repairLimits(project)
	if !ok || parent == nil || !g.idleRepairOwner(parent, project) {
		return nil, errRepairStale
	}
	dir, err := g.repairDirectory(child)
	if err != nil {
		return nil, err
	}
	p := g.permissionFor(conn, &clefpb.SendPromptRequest{SessionId: parent.Id, ToolId: parent.ToolId})
	a := &repairAuthorization{bound: proto.CloneOf(b), peer: conn, project: project, owner: parent.Id, run: child.LatestRun.RunId, dir: dir, identity: g.conversationTarget(child), coordination: revision, permission: p, credential: g.secrets.ProviderVersion(provider)}
	if !a.usable() || g.repairSpent(a) {
		return nil, errors.New("no unused local repair is available for this commit")
	}
	return a, nil
}

func (a *repairAuthorization) key() string {
	return fmt.Sprintf("pr-repair/%x", sha256.Sum256(fmt.Appendf(nil, "%q/%q/%q", a.project, strings.ToLower(a.bound.Url), a.bound.HeadSha)))
}

func (g *Gateway) repairSpent(a *repairAuthorization) bool {
	if a == nil || a.bound == nil {
		return true
	}
	spent, err := g.bridgeIndex.PRRepairRecorded(a.key())
	if err != nil {
		slog.Warn("repair receipt unavailable", "err", err)
		return true
	}
	return spent
}

func (g *Gateway) repairGrant(project string) *repairAuthorization {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	return g.repairGrantLocked(project)
}

func (g *Gateway) repairGrantLocked(project string) *repairAuthorization {
	a := g.decisions.grants[project]
	if a == nil || !a.connected() {
		return nil
	}
	rule := g.decisions.settings.Route(project, models.PRReview)
	if rule.Mode != models.Active || a.credential != g.secrets.ProviderVersion(rule.Provider) {
		return nil
	}
	return a
}

func (g *Gateway) inspectRepair(ctx context.Context, a *repairAuthorization, ref gh.PRRef) error {
	git := func(args ...string) (string, error) {
		r, err := g.runGitSyncCommand(ctx, a.bound.SessionId, a.dir, append([]string{"git"}, args...)...)
		if err != nil {
			return "", errors.New("could not inspect the local repair checkout")
		}
		return strings.TrimSpace(r.Stdout), nil
	}
	remote, err := git("remote", "get-url", "origin")
	if err != nil || !matchesRepairRemote(remote, ref) {
		return errors.New("the local origin does not match the watched repository")
	}
	head, err := git("rev-parse", "HEAD")
	if err != nil || head != a.bound.HeadSha {
		return errors.New("the local worktree is not on the watched PR commit")
	}
	changes, err := git("status", "--porcelain")
	if err != nil || changes != "" {
		return errors.New("local repair requires a clean worktree")
	}
	return nil
}

func matchesRepairRemote(origin string, r gh.PRRef) bool {
	repo := strings.ToLower(r.Host + "/" + r.Owner + "/" + r.Repo)
	raw := strings.TrimSuffix(strings.ToLower(origin), ".git")
	return raw == "https://"+repo || raw == "ssh://git@"+repo || raw == "git@"+strings.Replace(repo, "/", ":", 1)
}

type repairLaunch struct {
	grant   *repairAuthorization
	request models.Request
	event   gh.RepairCandidate
}

type repairContextKey struct{}

func (a *repairAuthorization) usable() bool {
	return a.connected() && a.credential != 0 && a.identity != "" && a.permission.target != "" && (a.permission.mode == auth.AgentAuto || a.permission.mode == auth.AgentFull)
}

func (g *Gateway) idleRepairOwner(parent *clefpb.Session, project string) bool {
	return g.dispatchCoordinator(parent) && parent.ProjectId == project && !g.threadBusy(parent.Id) && !parent.PendingApproval && parent.GetGoal().GetStatus() != goalActive
}

func (a *repairAuthorization) boundTo(sid, url, head string) bool {
	return sid == a.bound.SessionId && url == a.bound.Url && head == a.bound.HeadSha
}

func (a *repairAuthorization) matches(p *repairLaunch) bool {
	return a != nil && p.request.Mode == models.Active && a.project == p.request.Scope && a.credential == p.request.Credential && a.boundTo(p.event.SessionID, p.event.Ref.URL, p.event.HeadSHA)
}

func (g *Gateway) repairThreadCurrent(a *repairAuthorization, child *clefpb.Session) bool {
	return g.localProjectThread(child) && !g.strictRun(child.Id) && g.shouldUseStructuredAdapter(child.ToolId) && child.ParentSessionId == a.owner && child.ProjectId == a.project
}

func (g *Gateway) repairScopeCurrent(a *repairAuthorization, child *clefpb.Session) bool {
	revision, ok := g.repairLimits(a.project)
	if !ok || revision != a.coordination || !g.repairThreadCurrent(a, child) {
		return false
	}
	parent := g.sessionSnapshot(a.owner)
	if parent == nil || !g.dispatchCoordinator(parent) || parent.ProjectId != a.project || g.conversationTarget(child) != a.identity {
		return false
	}
	permission := g.permissionFor(a.peer, &clefpb.SendPromptRequest{SessionId: a.owner, ToolId: parent.ToolId})
	dir, err := g.repairDirectory(child)
	return err == nil && dir == a.dir && permission == a.permission
}

func (g *Gateway) currentRepair(p *repairLaunch, before bool) error {
	a := p.grant
	if !a.matches(p) || !a.connected() || !g.decisionCurrent(p.request) {
		return errRepairStale
	}
	child := g.sessionSnapshot(a.bound.SessionId)
	if child == nil || !g.repairScopeCurrent(a, child) {
		return errRepairStale
	}
	if before && (g.repairGrant(a.project) != a || !orchestration.BoundReview(child, a.bound.Url, a.bound.HeadSha) || child.GetLatestRun().GetRunId() != a.run || g.threadBusy(child.Id)) {
		return errRepairStale
	}
	return nil
}

func (g *Gateway) submissionPermission(ctx context.Context, conn *peerConn, in *clefpb.SendPromptRequest) (agentRun, error) {
	permission := g.permissionFor(conn, in)
	p, ok := ctx.Value(repairContextKey{}).(*repairLaunch)
	if !ok {
		return permission, nil
	}
	if permission != p.grant.permission || g.currentRepair(p, true) != nil {
		return agentRun{}, errRepairStale
	}
	permission.repair = p
	return permission, nil
}

func (g *Gateway) checkTurnRepair(ctx context.Context, sid string) error {
	a, _ := ctx.Value(agentRunKey{}).(agentRun)
	if a.repair == nil || a.parentRun == "" {
		return nil
	}
	return g.checkRepairLaunch(ctx, a.repair, sid)
}

func (g *Gateway) checkRepairLaunch(ctx context.Context, p *repairLaunch, sid string) error {
	if p.grant.bound.SessionId != sid {
		return errRepairStale
	}
	if err := g.currentRepair(p, false); err != nil {
		return err
	}
	if err := g.inspectRepair(ctx, p.grant, p.event.Ref); err != nil {
		return err
	}
	if err := p.event.Recheck(ctx); err != nil {
		return err
	}
	return g.currentRepair(p, false)
}
