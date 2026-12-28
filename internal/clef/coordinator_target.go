package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type dispatchThreadInput struct {
	ThreadID    string `json:"thread_id"`
	Title       string `json:"title"`
	Prompt      string `json:"prompt"`
	CLI         string `json:"cli"`
	Model       string `json:"model"`
	Effort      string `json:"effort"`
	UseWorktree *bool  `json:"use_worktree"`
	Wait        *bool  `json:"wait"`
	WakePolicy  string `json:"wake_policy"`
	WaveID      string `json:"wave_id"`
}

type parsedDispatchThread struct {
	approved             bool
	threadID             string
	title                string
	prompt               string
	cli                  string
	model                string
	effort               string
	useWorktreeRequested bool
	wait                 bool
	wakePolicy           string
	waveID               string
}

func normalizeOptionalDispatchField(raw string, lower bool) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.EqualFold(trimmed, "auto") || strings.EqualFold(trimmed, "default") {
		return ""
	}
	if lower {
		return strings.ToLower(trimmed)
	}
	return trimmed
}

func parseDispatchThreadInput(rawInput json.RawMessage) (parsedDispatchThread, error) {
	var in dispatchThreadInput
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return parsedDispatchThread{}, fmt.Errorf("invalid dispatch input: %w", err)
	}
	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" {
		return parsedDispatchThread{}, errors.New("prompt is required")
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = "Thread Task"
	}
	cli := strings.ToLower(strings.TrimSpace(in.CLI))
	if cli == "auto" {
		cli = ""
	}
	return parsedDispatchThread{
		threadID:             strings.TrimSpace(in.ThreadID),
		title:                title,
		prompt:               prompt,
		cli:                  cli,
		model:                normalizeOptionalDispatchField(in.Model, false),
		effort:               normalizeOptionalDispatchField(in.Effort, true),
		useWorktreeRequested: in.UseWorktree != nil && *in.UseWorktree,
		wait:                 in.Wait != nil && *in.Wait,
		wakePolicy:           strings.TrimSpace(in.WakePolicy),
		waveID:               strings.TrimSpace(in.WaveID),
	}, nil
}

func (g *Gateway) runtimeCLIs() []*clefpb.CliRuntimeInfo {
	rawTools, _ := g.snapshotBootstrapTools()
	return g.buildBootstrapCLIs(rawTools)
}

func findCLIRuntimeInfo(clis []*clefpb.CliRuntimeInfo, cliID string) *clefpb.CliRuntimeInfo {
	for _, c := range clis {
		if strings.EqualFold(c.GetId(), cliID) {
			return c
		}
	}
	return nil
}

func cliSupportsModel(c *clefpb.CliRuntimeInfo, model string) bool {
	if c == nil || model == "" {
		return false
	}
	if strings.EqualFold(c.GetDefaultModel(), model) {
		return true
	}
	for _, candidate := range c.GetModels() {
		if strings.EqualFold(candidate, model) {
			return true
		}
	}
	return false
}

func inferCLIForModel(clis []*clefpb.CliRuntimeInfo, parentCLI, model string) string {
	if parentInfo := findCLIRuntimeInfo(clis, parentCLI); cliSupportsModel(parentInfo, model) {
		return parentCLI
	}
	for _, c := range clis {
		if c.GetFound() && c.GetEnabled() && cliSupportsModel(c, model) {
			return c.GetId()
		}
	}
	for _, c := range clis {
		if cliSupportsModel(c, model) {
			return c.GetId()
		}
	}
	return parentCLI
}

func sanitizeEffortForCLI(info *clefpb.CliRuntimeInfo, model, effort string) string {
	if effort == "" || info == nil {
		return effort
	}
	activeModel := fallbackStr(model, info.GetDefaultModel())
	if lvlList, ok := info.GetModelEffortLevels()[activeModel]; ok {
		if slices.Contains(lvlList.GetLevels(), effort) {
			return effort
		}
		return ""
	}
	if !slices.Contains(info.GetEffortLevels(), effort) {
		return ""
	}
	return effort
}

func (g *Gateway) validateRequestedDispatchCLI(clis []*clefpb.CliRuntimeInfo, cli string) error {
	if g.toolExecHook != nil {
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

func resolveChildModelAndEffort(
	targetInfo *clefpb.CliRuntimeInfo,
	sameCLI bool,
	parentModel, parentEffort, requestedModel, requestedEffort string,
) (string, string) {
	if requestedModel != "" {
		if requestedEffort != "" {
			return requestedModel, sanitizeEffortForCLI(targetInfo, requestedModel, requestedEffort)
		}
		if sameCLI && strings.EqualFold(requestedModel, parentModel) {
			return requestedModel, sanitizeEffortForCLI(targetInfo, requestedModel, parentEffort)
		}
		return requestedModel, ""
	}
	if !sameCLI {
		return "", sanitizeEffortForCLI(targetInfo, "", requestedEffort)
	}
	if requestedEffort != "" {
		return parentModel, sanitizeEffortForCLI(targetInfo, parentModel, requestedEffort)
	}
	return parentModel, parentEffort
}

func (g *Gateway) resolveDispatchTarget(
	projectID, parentSessionID string,
	parsed parsedDispatchThread,
) (cli, model, effort string, proj *clefpb.Project, err error) {
	parentCLI, parentModel, parentEffort, proj := g.resolveParentDispatchContext(projectID, parentSessionID)
	clis := g.runtimeCLIs()

	cli = parsed.cli
	switch {
	case cli != "":
		if err := g.validateRequestedDispatchCLI(clis, cli); err != nil {
			return "", "", "", nil, err
		}
	case parsed.model != "":
		cli = inferCLIForModel(clis, parentCLI, parsed.model)
	default:
		cli = parentCLI
	}
	if parsed.approved {
		return cli, parsed.model, parsed.effort, proj, nil
	}

	targetInfo := findCLIRuntimeInfo(clis, cli)
	sameCLI := strings.EqualFold(cli, parentCLI)
	model, effort = resolveChildModelAndEffort(targetInfo, sameCLI, parentModel, parentEffort, parsed.model, parsed.effort)
	if pinned := magpieModel(cli); pinned != "" {
		model = pinned
	}
	return cli, model, effort, proj, nil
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
	parsed parsedDispatchThread,
) (cli, model, effort string, err error) {
	baseCLI, baseModel, baseEffort := g.resolveContinueThreadBase(child, projectID, parentSessionID)
	clis := g.runtimeCLIs()

	cli = parsed.cli
	switch {
	case cli != "":
		if err := g.validateRequestedDispatchCLI(clis, cli); err != nil {
			return "", "", "", err
		}
	case parsed.model != "":
		cli = inferCLIForModel(clis, baseCLI, parsed.model)
	default:
		cli = baseCLI
	}

	if cli != child.GetToolId() && g.dispatchRun(parentSessionID) != "" {
		return "", "", "", errors.New("switch runtime in the child thread before continuing")
	}
	if parsed.approved {
		return cli, parsed.model, parsed.effort, nil
	}
	targetInfo := findCLIRuntimeInfo(clis, cli)
	sameCLI := strings.EqualFold(cli, baseCLI)
	model, effort = resolveChildModelAndEffort(targetInfo, sameCLI, baseModel, baseEffort, parsed.model, parsed.effort)
	if pinned := magpieModel(cli); pinned != "" {
		model = pinned
	}
	return cli, model, effort, nil
}

func (g *Gateway) validateReuseThreadEligibility(parentSessionID string, child *clefpb.Session, parsed parsedDispatchThread) error {
	if g.isProjectMainChatSession(child) {
		return errors.New("cannot dispatch follow-up into project main coordinator session")
	}
	if g.turnInProgress(child.GetId()) || g.sessionStatus(child.GetId()) == "running" {
		return errors.New("thread already running")
	}
	if child.GetArchived() {
		return fmt.Errorf("cannot dispatch follow-up into archived thread %q", child.GetId())
	}
	if g.dispatchRun(parentSessionID) != "" && child.GetParentSessionId() != parentSessionID {
		return errors.New("dispatch requires a child of this coordinator")
	}
	if parsed.useWorktreeRequested && child.GetWorktreeMode() != "worktree" {
		return fmt.Errorf("cannot run code-mutating worktree task in read-only thread %q; omit thread_id with use_worktree=true to start an isolated worktree thread", child.GetId())
	}
	return nil
}

func (g *Gateway) resolveOrCreateDispatchThread(
	ctx context.Context,
	projectID, parentSessionID string,
	parsed parsedDispatchThread,
) (child *clefpb.Session, cli, model, effort string, reused bool, err error) {
	if parsed.threadID != "" {
		return g.reuseDispatchThread(projectID, parentSessionID, parsed)
	}

	var proj *clefpb.Project
	cli, model, effort, proj, err = g.resolveDispatchTarget(projectID, parentSessionID, parsed)
	if err != nil {
		return nil, "", "", "", false, err
	}
	useWorktree := parsed.useWorktreeRequested && proj != nil && proj.GetIsGitRepo()
	if parsed.useWorktreeRequested && !useWorktree {
		return nil, "", "", "", false, errors.New("editing requires a Git worktree")
	}
	child, err = g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		Title: parsed.title, ProjectId: projectID, ParentSessionId: parentSessionID, ToolId: cli, Model: model, Effort: effort, UseWorktree: useWorktree,
	})
	if err != nil {
		return nil, "", "", "", false, err
	}
	return child, cli, model, effort, false, nil
}

func (g *Gateway) reuseDispatchThread(projectID, parentSessionID string, parsed parsedDispatchThread) (*clefpb.Session, string, string, string, bool, error) {
	child, err := g.requireProjectThread(projectID, parsed.threadID)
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
	if parsed.approved {
		child.Model, child.Effort = model, effort
	}
	return child, cli, model, effort, true, nil
}
