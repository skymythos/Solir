package connector

import (
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func scanSessionMaterials(
	home string,
	grant sandbox.DiscoveryGrant,
	scrub func(string) string,
	bundle *MaterialScanBundle,
	seen map[string]bool,
) {
	cands, err := localenv.PreviewExternalSessions(home, grant, []string{"claude", "codex"}, nil)
	if err != nil {
		return
	}
	for _, c := range cands {
		if c.Source != "claude" && c.Source != "codex" {
			continue
		}
		_, msgs, err := localenv.LoadExternalSessionMessages(home, grant, c.ID, []string{c.Source})
		if err != nil || len(msgs) == 0 {
			continue
		}
		wireSession := buildSessionWire(c, msgs, scrub)
		addCandidate(bundle, seen, MaterialCandidate{
			Wire: ImportItemWire{
				ID:          deriveMaterialID("session", c.Source, "global", c.ProjectCWD, c.ID),
				Source:      c.Source,
				Name:        clampName(c.Title),
				Scope:       "global",
				ProjectPath: c.ProjectCWD,
				Kind:        "session",
				Session:     &wireSession,
			},
			Preview:           previewSnippet(applyScrub(scrub, c.Preview)),
			SizeBytes:         int64(len(wireSession.Messages) * 128),
			SelectedByDefault: false,
		})
	}
}

func buildSessionWire(c localenv.ExternalSessionCandidate, msgs []localenv.ImportedSessionMessage, scrub func(string) string) ImportSessionWire {
	truncated := false
	sliceMsgs := msgs
	if len(sliceMsgs) > maxSessionExportMessages {
		sliceMsgs = sliceMsgs[len(sliceMsgs)-maxSessionExportMessages:]
		truncated = true
	}
	out := make([]ImportSessionMessageWire, 0, len(sliceMsgs))
	for _, m := range sliceMsgs {
		role := "user"
		if strings.EqualFold(m.Role, "assistant") {
			role = "assistant"
		}
		text := strings.TrimSpace(applyScrub(scrub, m.Content))
		if text == "" {
			continue
		}
		item := ImportSessionMessageWire{Role: role, Text: text}
		if m.TimestampUnix > 0 {
			item.CreatedAt = time.Unix(m.TimestampUnix, 0).UTC().Format(time.RFC3339)
		}
		out = append(out, item)
	}
	updatedAt := ""
	if c.UpdatedAtUnix > 0 {
		updatedAt = time.Unix(c.UpdatedAtUnix, 0).UTC().Format(time.RFC3339)
	}
	return ImportSessionWire{
		SessionID:    c.ID,
		Title:        c.Title,
		CWD:          c.ProjectCWD,
		UpdatedAt:    updatedAt,
		MessageCount: len(out),
		Truncated:    truncated,
		Messages:     out,
	}
}
