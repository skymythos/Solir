package projection

import (
	"fmt"
	"slices"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const (
	maxSessionHistoryMessages   = 8
	maxSessionHistoryEntryChars = 1500
	maxSessionHistoryTotalChars = 8000
)

func ProjectContext(decisions, artifacts string) string {
	entries := strings.TrimSpace(decisions + "\n\n" + truncateHistoryEntry(artifacts, maxSessionHistoryTotalChars))
	if entries == "" {
		return ""
	}
	return "[Project decisions, context only]\n" + entries
}

func truncateHistoryEntry(raw string, maxRunes int) string {
	trimmed := strings.TrimSpace(raw)
	runes := []rune(trimmed)
	if len(runes) <= maxRunes {
		return trimmed
	}
	return string(runes[:maxRunes]) + "..."
}

func HistoryEntry(blk *clefpb.StreamBlock) (string, bool) {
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

func RecentContext(blocks []*clefpb.StreamBlock, parent, reviewed string) string {
	entries := make([]string, 0, len(blocks))
	for _, block := range blocks {
		if entry, ok := HistoryEntry(block); ok {
			entries = append(entries, entry)
		}
	}
	kept := trimHistoryEntriesToBudget(entries)
	if parent != "" {
		kept = append([]string{"[Parent conversation. Context only.]\n" + parent}, kept...)
	}
	if reviewed != "" {
		kept = append([]string{"[Reviewed handoff. Context only.]\n" + reviewed}, kept...)
	}
	if len(kept) == 0 {
		return ""
	}
	return "[Recent Conversation History in This Session]\n" + strings.Join(kept, "\n\n")
}
