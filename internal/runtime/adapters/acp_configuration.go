package adapters

import (
	"fmt"
	"strings"
)

func mapACPEffortValue(effort string, opt acpConfigOption) string {
	clean := strings.ToLower(strings.TrimSpace(effort))
	if clean == "" {
		return ""
	}

	for _, item := range opt.Options {
		if strings.EqualFold(item.Value, clean) {
			return item.Value
		}
	}
	if clean == "max" {
		return mapACPEffortValue("xhigh", opt)
	}
	if clean == "xhigh" {
		for _, item := range opt.Options {
			if strings.EqualFold(item.Value, "high") {
				return item.Value
			}
		}
	}
	return ""
}

func resolveACPTargetMode(parsed *parsedTurnRequest, current string, available []string) string {
	if len(available) == 0 {
		return ""
	}
	want := "default"
	switch {
	case strings.EqualFold(parsed.collaborationMode, "plan"):
		want = "plan"
	case strings.EqualFold(parsed.permissionMode, "auto"):
		want = "auto"
	case strings.EqualFold(parsed.permissionMode, "strict"):
		want = "default"
	}
	targets := []string{want}
	if want != "plan" && strings.EqualFold(current, "plan") {
		targets = append(targets, "default", "ask", "build", "code")
	}
	for _, target := range targets {
		for _, mode := range available {
			if strings.EqualFold(mode, target) {
				return mode
			}
		}
	}
	return ""
}

func formatACPUserPromptWithSystem(parsed *parsedTurnRequest, isNewSession bool, serverSupportsSystemPrompt bool) string {
	if !isNewSession || parsed.systemPrompt == "" || serverSupportsSystemPrompt {
		return parsed.prompt
	}
	return fmt.Sprintf("[System Instructions]\n%s\n\n[User Request]\n%s", parsed.systemPrompt, parsed.prompt)
}

func mapACPAgyAddDirs(workDir string, attachments []string) []string {
	if len(attachments) == 0 {
		return nil
	}
	cleanWork := strings.TrimSpace(workDir)
	seen := make(map[string]bool)
	var args []string
	for _, raw := range attachments {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		dir := p
		if idx := strings.LastIndex(p, "/"); idx > 0 {
			dir = p[:idx]
		}
		if dir == "" || dir == cleanWork || seen[dir] {
			continue
		}
		seen[dir] = true
		args = append(args, "--add-dir", dir)
	}
	return args
}

func isAutoOrEmptyModel(model string) bool {
	clean := strings.TrimSpace(model)
	return clean == "" || strings.EqualFold(clean, "auto") || strings.EqualFold(clean, "default")
}

func parseACPNewSessionMeta(res acpSessionNewResult, p *parsedTurnRequest) *acpSessionMeta {
	meta := &acpSessionMeta{
		acpSessionID: strings.TrimSpace(res.SessionID),
		toolID:       p.toolID,
	}
	if p.toolID == "dsh" && p.env["SOLIR_MAAS_API_KEY"] != "" {
		meta.dshProvider = "deepseek-official"
	}
	if res.Models != nil {
		meta.hasModels = true
		for _, model := range res.Models.AvailableModels {
			meta.legacyModels = append(meta.legacyModels, acpConfigOptionValue{Value: model.ModelID})
		}
		meta.legacyModel = strings.TrimSpace(res.Models.CurrentModelID)
	}
	if res.Modes != nil {
		meta.legacyMode = strings.TrimSpace(res.Modes.CurrentModeID)
		for _, m := range res.Modes.AvailableModes {
			if id := strings.TrimSpace(m.ID); id != "" {
				meta.legacyModes = append(meta.legacyModes, id)
			}
		}
	}
	meta.replaceOptions(res.ConfigOptions)
	return meta
}
