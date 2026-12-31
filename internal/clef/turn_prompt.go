package clef

import (
	"fmt"
	"github.com/SkyMythos-ai/skybot/internal/clef/a2ui"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
	"path/filepath"
	"slices"
	"strings"
)

const (
	maxSessionHistoryMessages   = 8
	maxSessionHistoryEntryChars = 1500
	maxSessionHistoryTotalChars = 8000
)

func fallbackStr(v, def string) string {
	if strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}

func appendBuiltinA2UISkillPrompt(existing string) string {
	const marker = "Solir A2UI v1.0 Interactive Surface Output:"
	if strings.Contains(existing, marker) {
		return existing
	}
	if strings.TrimSpace(existing) == "" {
		return a2ui.SkillPrompt()
	}
	return existing + "\n\n" + a2ui.SkillPrompt()
}

func cliPrompt(toolID, prompt, systemPrompt string) string {
	if strings.EqualFold(toolID, "claude") {
		return prompt
	}
	return combinePromptSections(systemPrompt, prompt)
}

func truncateHistoryEntry(raw string, maxRunes int) string {
	trimmed := strings.TrimSpace(raw)
	runes := []rune(trimmed)
	if len(runes) <= maxRunes {
		return trimmed
	}
	return string(runes[:maxRunes]) + "..."
}

func formatSessionHistoryEntry(blk *clefpb.StreamBlock) (string, bool) {
	roleLabel := ""
	switch blk.GetRole() {
	case clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER:
		roleLabel = "User"
	case clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT:
		roleLabel = "Assistant"
	default:
		return "", false
	}
	content := truncateHistoryEntry(blk.GetContent(), maxSessionHistoryEntryChars)
	if content == "" {
		return "", false
	}
	return fmt.Sprintf("%s:\n%s", roleLabel, content), true
}

func trimHistoryEntriesToBudget(entries []string) []string {
	if len(entries) == 0 {
		return entries
	}
	total, start := 0, len(entries)
	for i, entry := range slices.Backward(entries) {
		if len(entries)-i > maxSessionHistoryMessages || total > 0 && total+len(entry) > maxSessionHistoryTotalChars {
			break
		}
		total += len(entry)
		start = i
	}
	return entries[start:]
}

func includeParentContext(history sessionlog.ThreadHistory, toolID string) bool {
	origin := history.Origin
	return origin != nil && origin.Tool == toolID && origin.Context != "" && history.Reviewed == "" && origin.Receiver == history.Latest.Receiver
}

func (g *Gateway) buildRecentSessionHistoryContext(sessionID, currentRunID, toolID string) string {
	sid := strings.TrimSpace(sessionID)
	if sid == "" || g.cfg.Sessions == nil {
		return ""
	}
	history := g.cfg.Sessions.History(sid)
	events := history.Tail
	currentBlockID := "blk-u-" + currentRunID
	entries := make([]string, 0, len(events))
	for _, ev := range events {
		if ev.BlockID == currentBlockID || ev.BlockKind != sessionlog.BlockText {
			continue
		}
		blk := envelopeToStreamBlock(ev, toolID)
		if blk.GetToolId() != toolID {
			entries = entries[:0]
			continue
		}
		if formatted, ok := formatSessionHistoryEntry(blk); ok {
			entries = append(entries, formatted)
		}
	}
	kept := trimHistoryEntriesToBudget(entries)
	if origin := history.Origin; includeParentContext(history, toolID) {
		kept = append([]string{"[Parent conversation. Context only.]\n" + origin.Context}, kept...)
	}
	if history.Reviewed != "" && history.Latest.Tool == toolID {
		kept = append([]string{"[Reviewed handoff. Context only.]\n" + history.Reviewed}, kept...)
	}
	if len(kept) == 0 {
		return ""
	}
	return "[Recent Conversation History in This Session]\n" + strings.Join(kept, "\n\n")
}

func dedupeNonEmptyStrings(items []string) []string {
	var out []string
	for _, item := range items {
		t := strings.TrimSpace(item)
		if t == "" || slices.Contains(out, t) {
			continue
		}
		out = append(out, t)
	}
	return out
}

func appendAttachmentsToPrompt(prompt string, attachments []string) string {
	if len(attachments) == 0 {
		return prompt
	}
	return prompt + "\n\nAttached files:\n- " + strings.Join(attachments, "\n- ")
}

func buildCodexPromptArgs(prompt, model, effort string) []string {
	args := []string{"exec", "--skip-git-repo-check", "--json"}
	if model != "" {
		args = append(args, "--model", model)
	}
	if effort != "" {
		args = append(args, "-c", fmt.Sprintf("model_reasoning_effort=%q", effort))
	}
	return append(args, prompt)
}

func appendModelAndPrompt(args []string, model, prompt string) []string {
	if model != "" {
		args = append(args, "--model", model)
	}
	return append(args, "-p", prompt)
}

func buildAgyPromptArgs(prompt, model, effort string, attachments []string) []string {
	args := []string{"--output-format", "json"}
	wireModel, wireEffort := tools.ResolveAgyModelVariant(model, effort)
	if wireModel != "" {
		args = append(args, "--model", wireModel)
	}
	if wireEffort != "" {
		args = append(args, "--effort", wireEffort)
	}
	args = appendAgyAttachmentDirs(args, attachments)
	return append(args, "-p", prompt)
}

func buildToolPromptArgs(toolID, prompt, model, effort string, attachments []string) []string {
	switch strings.ToLower(strings.TrimSpace(toolID)) {
	case "codex":
		return buildCodexPromptArgs(prompt, model, effort)
	case "claude":
		args := []string{"--output-format", "json"}
		if effort != "" {
			args = append(args, "--effort", effort)
		}
		return appendModelAndPrompt(args, model, prompt)
	case "agy":
		return buildAgyPromptArgs(prompt, model, effort, attachments)
	case "gemini", "qwen":
		return appendModelAndPrompt([]string{"--output-format", "json"}, model, prompt)
	default:
		return appendModelAndPrompt(nil, model, prompt)
	}
}

func appendAgyAttachmentDirs(args, attachments []string) []string {
	if len(attachments) == 0 {
		return args
	}
	seen := make(map[string]bool, len(attachments))
	for _, raw := range attachments {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		dir := filepath.Clean(filepath.Dir(p))
		if dir == "" || dir == "." || seen[dir] {
			continue
		}
		seen[dir] = true
		args = append(args, "--add-dir", dir)
	}
	return args
}
