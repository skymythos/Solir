package clef

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func (g *Gateway) validateDispatchCLI(clis []*clefpb.CliRuntimeInfo, cli string, assignment orchestration.Assignment) error {
	if assignment.ParentRunID != "" && !adapters.SupportsRunPermission(cli) {
		return errors.New("unsupported delegated runtime")
	}
	if assignment.CLI == "" || g.toolExecHook != nil {
		return nil
	}
	var installedIDs []string
	targetInstalled := false
	for _, c := range clis {
		if !c.GetFound() || !c.GetEnabled() {
			continue
		}
		installedIDs = append(installedIDs, c.GetId())
		if strings.EqualFold(c.GetId(), cli) {
			targetInstalled = true
		}
	}
	if len(installedIDs) == 0 || targetInstalled || g.resolveToolBinary(cli) != "" {
		return nil
	}
	return fmt.Errorf("CLI %q is not installed; available CLIs: %s", cli, strings.Join(installedIDs, ", "))
}

func (g *Gateway) resolveParentDispatchContext(projectID, parentSessionID string) (parentCLI, parentModel, parentEffort string, proj *clefpb.Project) {
	parent := g.sessionSnapshot(parentSessionID)
	proj = g.projectSnapshot(projectID)
	parentCLI = strings.ToLower(fallbackStr(parent.GetToolId(), fallbackStr(proj.GetCoordinatorTool(), "claude")))
	parentModel = strings.TrimSpace(parent.GetModel())
	parentEffort = strings.ToLower(strings.TrimSpace(parent.GetEffort()))
	g.runStateMu.RLock()
	active := g.sessionActivity[parentSessionID]
	g.runStateMu.RUnlock()
	if active.runID != "" && active.tool != "" {
		return active.tool, active.model, active.effort, proj
	}
	return parentCLI, parentModel, parentEffort, proj
}

func (g *Gateway) resolveDispatchTarget(
	projectID, parentSessionID string,
	parsed orchestration.Assignment,
) (cli, model, effort string, proj *clefpb.Project, err error) {
	parentCLI, parentModel, parentEffort, proj := g.resolveParentDispatchContext(projectID, parentSessionID)
	g.asyncMu.Lock()
	preference := g.ledger.Policies[projectID].NewThreads
	g.asyncMu.Unlock()
	parentCLI, parentModel, parentEffort = parsed.NewThreadBase(preference, parentCLI, parentModel, parentEffort)
	cli, model, effort, err = g.assignmentTarget(parsed, parentCLI, parentModel, parentEffort)
	return cli, model, effort, proj, err
}

func (g *Gateway) assignmentTarget(parsed orchestration.Assignment, baseCLI, baseModel, baseEffort string) (string, string, string, error) {
	clis := g.runtimeCLIs(parsed.ParentRunID != "")
	cli, model, effort := parsed.Target(clis, baseCLI, baseModel, baseEffort)
	if err := g.validateDispatchCLI(clis, cli, parsed); err != nil {
		return "", "", "", err
	}
	if pinned := magpieModel(cli); !parsed.Approved && pinned != "" {
		model = pinned
	}
	return cli, model, effort, nil
}

func (g *Gateway) resolveContinueThreadBase(child *clefpb.Session, projectID, parentSessionID string) (string, string, string) {
	baseCLI := strings.ToLower(strings.TrimSpace(child.GetToolId()))
	if baseCLI == "" {
		parentCLI, _, _, _ := g.resolveParentDispatchContext(projectID, parentSessionID)
		baseCLI = parentCLI
	}
	baseModel := strings.TrimSpace(child.GetModel())
	baseEffort := strings.ToLower(strings.TrimSpace(child.GetEffort()))
	return baseCLI, baseModel, baseEffort
}

func (g *Gateway) resolveContinueThreadTarget(
	child *clefpb.Session,
	projectID, parentSessionID string,
	parsed orchestration.Assignment,
) (cli, model, effort string, err error) {
	baseCLI, baseModel, baseEffort := g.resolveContinueThreadBase(child, projectID, parentSessionID)
	cli, model, effort, err = g.assignmentTarget(parsed, baseCLI, baseModel, baseEffort)
	if err != nil {
		return "", "", "", err
	}
	if cli != child.GetToolId() && g.dispatchRun(parentSessionID) != "" {
		return "", "", "", errors.New("switch runtime in the child thread before continuing")
	}
	return cli, model, effort, nil
}

func (g *Gateway) validateReuseThreadEligibility(parentSessionID string, child *clefpb.Session, parsed orchestration.Assignment) error {
	if g.isProjectMainChatSession(child) {
		return errors.New("cannot dispatch follow-up into project main coordinator session")
	}
	if child.GetPendingApproval() || g.threadBusy(child.GetId()) {
		return errors.New("thread already running")
	}
	if child.GetArchived() {
		return fmt.Errorf("cannot dispatch follow-up into archived thread %q", child.GetId())
	}
	if g.dispatchRun(parentSessionID) != "" && child.GetParentSessionId() != parentSessionID {
		return errors.New("dispatch requires a child of this coordinator")
	}
	return g.validateFollowupWorkspace(parentSessionID, child, parsed)
}

func (g *Gateway) validateFollowupWorkspace(parentSessionID string, child *clefpb.Session, parsed orchestration.Assignment) error {
	if g.activeWorkspaceCoordinator(g.sessionSnapshot(parentSessionID)) || child.WorkspaceId != "" {
		if parsed.ParentRunID == "" || parsed.ParentRunID != g.dispatchRun(parentSessionID) || !g.visibleCoordinatorChild(child, parentSessionID) {
			return errors.New("workspace assignment changed")
		}
		return nil
	}
	if parsed.UseWorktree && child.GetWorktreeMode() != "worktree" {
		return fmt.Errorf("cannot run code-mutating worktree task in read-only thread %q; omit thread_id with use_worktree=true to start an isolated worktree thread", child.GetId())
	}
	return nil
}

func (g *Gateway) resolveOrCreateDispatchThread(
	ctx context.Context,
	projectID, parentSessionID string,
	parsed orchestration.Assignment,
) (child *clefpb.Session, cli, model, effort string, reused bool, err error) {
	if parsed.ThreadID != "" {
		return g.reuseDispatchThread(projectID, parentSessionID, parsed)
	}

	var proj *clefpb.Project
	cli, model, effort, proj, err = g.resolveDispatchTarget(projectID, parentSessionID, parsed)
	if err != nil {
		return nil, "", "", "", false, err
	}
	useWorktree := parsed.UseWorktree && proj != nil && g.canStageProjectWorkspace(projectID)
	var owner string
	if parent := g.sessionSnapshot(parentSessionID); g.activeWorkspaceCoordinator(parent) {
		if parsed.ParentRunID == "" || parsed.ParentRunID != g.dispatchRun(parentSessionID) {
			return nil, "", "", "", false, errors.New("workspace assignment expired")
		}
		owner = workspaceOwnerID(parent)
		useWorktree = false
	}
	if owner == "" && parsed.UseWorktree && !useWorktree {
		return nil, "", "", "", false, errors.New("editing requires a local project workspace")
	}
	child, err = g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		Title: parsed.Title, ProjectId: projectID, ParentSessionId: parentSessionID, ToolId: cli, Model: model, Effort: effort, UseWorktree: useWorktree, WorkspaceId: owner,
	})
	if err != nil {
		return nil, "", "", "", false, err
	}
	return child, cli, model, effort, false, nil
}

func (g *Gateway) reuseDispatchThread(projectID, parentSessionID string, parsed orchestration.Assignment) (*clefpb.Session, string, string, string, bool, error) {
	child, err := g.requireProjectThread(projectID, parsed.ThreadID)
	if err != nil {
		return nil, "", "", "", false, err
	}
	if err = g.validateReuseThreadEligibility(parentSessionID, child, parsed); err != nil {
		return nil, "", "", "", false, err
	}
	cli, model, effort, err := g.resolveContinueThreadTarget(child, projectID, parentSessionID, parsed)
	if err != nil {
		return nil, "", "", "", false, err
	}
	if parsed.Approved {
		child.Model, child.Effort = model, effort
	}
	return child, cli, model, effort, true, nil
}
