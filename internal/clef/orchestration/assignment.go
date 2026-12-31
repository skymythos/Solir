package orchestration

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type AssignmentInput struct {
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

type Assignment struct {
	ParentRunID string
	Approved    bool
	ThreadID    string
	Title       string
	Prompt      string
	CLI         string
	Model       string
	Effort      string
	UseWorktree bool
	Wait        bool
	WakePolicy  string
	WaveID      string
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

func ParseAssignment(rawInput json.RawMessage) (Assignment, error) {
	var in AssignmentInput
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return Assignment{}, fmt.Errorf("invalid dispatch input: %w", err)
	}
	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" {
		return Assignment{}, errors.New("prompt is required")
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = "Thread Task"
	}
	cli := strings.ToLower(strings.TrimSpace(in.CLI))
	if cli == "auto" {
		cli = ""
	}
	return Assignment{
		ThreadID:    strings.TrimSpace(in.ThreadID),
		Title:       title,
		Prompt:      prompt,
		CLI:         cli,
		Model:       normalizeOptionalDispatchField(in.Model, false),
		Effort:      normalizeOptionalDispatchField(in.Effort, true),
		UseWorktree: in.UseWorktree != nil && *in.UseWorktree,
		Wait:        in.Wait != nil && *in.Wait,
		WakePolicy:  strings.TrimSpace(in.WakePolicy),
		WaveID:      strings.TrimSpace(in.WaveID),
	}, nil
}

func runtimeInfo(clis []*clefpb.CliRuntimeInfo, cliID string) *clefpb.CliRuntimeInfo {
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

func inferCLI(clis []*clefpb.CliRuntimeInfo, parentCLI, model string) string {
	if parentInfo := runtimeInfo(clis, parentCLI); cliSupportsModel(parentInfo, model) {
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
	activeModel := cmp.Or(strings.TrimSpace(model), info.GetDefaultModel())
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

func modelAndEffort(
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

func (a Assignment) NewThreadBase(preference *clefpb.ThreadPreference, cli, model, effort string) (string, string, string) {
	if preference == nil || a.ThreadID != "" || a.Approved || a.Model != "" || preference.ToolId != cmp.Or(a.CLI, cli) {
		return cli, model, effort
	}
	return preference.ToolId, normalizeOptionalDispatchField(preference.Model, false), preference.Effort
}

func (a Assignment) Target(clis []*clefpb.CliRuntimeInfo, baseCLI, baseModel, baseEffort string) (string, string, string) {
	cli := a.CLI
	if cli == "" && a.Model != "" {
		cli = inferCLI(clis, baseCLI, a.Model)
	}
	if cli == "" {
		cli = baseCLI
	}
	if a.Approved {
		return cli, a.Model, a.Effort
	}
	model, effort := modelAndEffort(runtimeInfo(clis, cli), strings.EqualFold(cli, baseCLI), baseModel, baseEffort, a.Model, a.Effort)
	return cli, model, effort
}
