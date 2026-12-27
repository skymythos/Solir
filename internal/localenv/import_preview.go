package localenv

import (
	"fmt"
	"path/filepath"
	"strings"
)

func compareImportCandidates(a, b scannedImportCandidate) int {
	if c := strings.Compare(a.proto.Source, b.proto.Source); c != 0 {
		return c
	}
	if c := strings.Compare(a.proto.Category, b.proto.Category); c != 0 {
		return c
	}
	if c := strings.Compare(a.proto.Name, b.proto.Name); c != 0 {
		return c
	}
	return strings.Compare(a.proto.Id, b.proto.Id)
}

func buildImportCandidateID(source, category, name string) string {
	slug := sanitizeID(name)
	if slug == "" {
		slug = "item"
	}
	return fmt.Sprintf("import:%s:%s:%s", source, category, slug)
}

func sanitizedMarkdownFileName(name string) string {
	trimmed := name
	if strings.EqualFold(filepath.Ext(trimmed), ".md") {
		trimmed = trimmed[:len(trimmed)-3]
	}
	slug := sanitizeID(trimmed)
	if slug == "" {
		slug = "imported"
	}
	return slug + ".md"
}

func formatImportPreview(raw string) string {
	single := strings.Join(strings.Fields(raw), " ")
	if single == "" {
		return ""
	}
	runes := []rune(single)
	if len(runes) <= maxImportPreviewRunes {
		return single
	}
	return string(runes[:maxImportPreviewRunes-3]) + "..."
}

func formatMCPPreview(srv *DiscoveredMCPServer) string {
	if srv.URL != "" {
		return formatImportPreview(srv.SourceType + ": " + srv.URL)
	}
	parts := make([]string, 0, 1+len(srv.Args))
	if srv.Command != "" {
		parts = append(parts, srv.Command)
	}
	parts = append(parts, srv.Args...)
	if len(parts) == 0 {
		return formatImportPreview(srv.SourceType + ": " + srv.Name)
	}
	return formatImportPreview(strings.Join(parts, " "))
}

func formatSkillPreview(desc string, raw []byte) string {
	if desc != "" && desc != defaultSkillDescText {
		return formatImportPreview(desc)
	}
	if preview := formatImportPreview(string(raw)); preview != "" {
		return preview
	}
	return formatImportPreview(desc)
}

func formatHookPreview(event, command string, args []string) string {
	parts := make([]string, 0, 1+len(args))
	parts = append(parts, command)
	parts = append(parts, args...)
	return formatImportPreview(event + ": " + strings.Join(parts, " "))
}
