package projects

import (
	"context"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/projects/internal/textsearch"
)

type ContentQuery = textsearch.ContentQuery
type FileMatch = textsearch.FileMatch
type TextMatches = textsearch.TextMatches

func (m *Manager) SearchProjectFiles(ctx context.Context, projectID, sessionID string, q ContentQuery, scrub func(string) string) (TextMatches, error) {
	listing, err := parseTreeQuery(ProjectTreeQuery{Directory: q.Directory, DirectChildren: true})
	if err != nil {
		return TextMatches{}, err
	}
	pattern, err := textsearch.NewMatcher(q.Query, scrub)
	if err != nil {
		return TextMatches{}, err
	}
	cfg := textsearch.Config{
		Directory:        listing.directory,
		Remaining:        listing.remaining,
		Query:            q,
		Scrub:            scrub,
		Walk:             walkWorkspace,
		RequireDirectory: requireDirectory,
		FilterEntry:      filterWalkEntry,
		IsTextKnown: func(ext, name string) (bool, bool) {
			_, text, known := classifyPathMeta(ext, name)
			return text, known
		},
	}
	return textsearch.Search(ctx, cfg, pattern, func() (string, error) {
		root, _, _, err := m.resolveWorkspacePath(projectID, scopeProject, strings.TrimSpace(sessionID), q.Directory, true)
		return root, err
	})
}
