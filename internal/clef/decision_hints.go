package clef

import (
	"context"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

var decisionPrivate = regexp.MustCompile(`(?i)(?:\b(?:bearer|api[_-]?key|token|password|secret|authorization)\s*[:= ]+["']?[^\s"']+|\b(?:sk-|gh[pousr]_|github_pat_|AIza|xox[baprs]-)[A-Za-z0-9_\-]{8,}|(?:https?://|/Users/|/home/|/private/|/var/|[a-z]:\\)[^\s]+|[\w.+-]+@[\w.-]+\.[a-z]{2,})`)

func (g *Gateway) decisionText(raw string, limit int) string {
	if strings.Contains(raw, "-----BEGIN ") || strings.Contains(raw, "```") {
		return ""
	}
	text := g.scrubber.ScrubString(strings.TrimSpace(raw))
	return truncateUTF8Bytes(decisionPrivate.ReplaceAllString(text, "[redacted]"), limit)
}

func (g *Gateway) contextChoices(project, message string) models.Hint {
	if g.projects == nil {
		return models.Hint{}
	}
	sources, err := g.projects.Inputs(project).List()
	if err != nil || len(sources) == 0 {
		return models.Hint{}
	}

	sources = sources[:min(len(sources), models.Candidates)]
	names := make([]string, 0, len(sources))
	for _, source := range sources {
		names = append(names, g.decisionText(filepath.Base(source.Path), models.LabelLimit))
	}
	return models.ContextHint(message, names)
}

func (g *Gateway) decisionHints(ctx context.Context, parent *clefpb.Session, message string) []string {
	type suggestion struct {
		request models.Request
		text    string
	}
	var pending []suggestion
	for _, scenario := range []string{models.ContextRanking, models.Complexity} {
		r := g.decisionFor(parent.ProjectId, scenario)
		if r.Mode == "" || ctx.Err() != nil {
			continue
		}
		input := models.ComplexityHint(message)
		if scenario == models.ContextRanking {
			input = g.contextChoices(parent.ProjectId, message)
		}
		if r.Mode == models.Shadow {
			g.asyncWG.Go(func() { g.decisions.ClassifyHint(g.baseCtx, r, input) })
			continue
		}
		ev, hint := g.decisions.ClassifyHint(ctx, r, input)
		if hint != "" {
			pending = append(pending, suggestion{ev.Request, hint})
		}
	}
	var hints []string
	for _, s := range pending {
		if g.decisionCurrent(s.request) {
			hints = append(hints, s.text)
		}
	}
	return hints
}
