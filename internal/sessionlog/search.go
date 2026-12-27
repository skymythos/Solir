package sessionlog

import (
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	exactSearchThreshold  = 200
	defaultArchiveAge     = 7 * 24 * time.Hour
	firstUnifiedIdeograph = 0x4e00
)

func (s *Store) SearchSessionsWithSnippets(query string, limit int) ([]SearchHit, error) {
	summaries, err := s.SearchSessions(query)
	if err != nil {
		return nil, err
	}
	if limit > 0 && len(summaries) > limit {
		summaries = summaries[:limit]
	}
	query = strings.ToLower(strings.TrimSpace(query))
	tokens := tokenize(query)
	hits := make([]SearchHit, 0, len(summaries))
	for _, sum := range summaries {
		hit := s.findSessionSnippet(sum, query, tokens)
		if hit.BlockID != "" || containsTerms(strings.ToLower(sum.Title), tokens) {
			hits = append(hits, hit)
		}
	}
	return hits, nil
}

func (s *Store) findSessionSnippet(sum SessionSummary, query string, tokens []string) SearchHit {
	hit := SearchHit{Summary: sum, Snippet: sum.Title}
	if len(tokens) == 0 {
		return hit
	}
	before := int64(0)
	for {
		events, _, err := s.Page(sum.ID, before, sum.Epoch, 200)
		if err != nil || len(events) == 0 {
			return hit
		}
		next, exact := findInPage(events, query, tokens, hit)
		if exact || len(events) < exactSearchThreshold {
			return next
		}
		hit = next
		before = events[0].Seq
	}
}

func containsTerms(lower string, tokens []string) bool {
	for _, term := range tokens {
		if !strings.Contains(lower, term) {
			return false
		}
	}
	return true
}

func findInPage(events []EventEnvelope, query string, tokens []string, hit SearchHit) (SearchHit, bool) {
	for _, ev := range slices.Backward(events) {
		if ev.BlockID == "" {
			continue
		}
		text := extractEnvelopeSearchText(ev)
		lower := strings.ToLower(text)
		match := strings.Index(lower, query)
		exact := match >= 0
		if !exact {
			if hit.BlockID != "" || !containsTerms(lower, tokens) {
				continue
			}
			match = strings.Index(lower, tokens[0])
		}
		hit.Snippet = matchingSnippet(text, utf8.RuneCountInString(lower[:match]))
		hit.BlockID = ev.BlockID
		hit.EventSeq = ev.Seq
		if exact {
			return hit, true
		}
	}
	return hit, false
}

func matchingSnippet(text string, match int) string {
	start := max(match-40, 0)
	runes := []rune(text)
	sliced := string(runes[start:min(len(runes), start+maxSnippetRunes)])
	if start+maxSnippetRunes < len(runes) {
		sliced += "..."
	}
	if start > 0 {
		sliced = "..." + sliced
	}
	return strings.Join(strings.Fields(sliced), " ")
}

func (s *Store) ArchiveColdSessions(olderThan time.Duration) ([]string, error) {
	if olderThan <= 0 {
		olderThan = defaultArchiveAge
	}
	cutoff := time.Now().UTC().Add(-olderThan)

	s.mu.Lock()
	defer s.mu.Unlock()

	var archived []string
	for id, sum := range s.summaries {
		if sum.UpdatedAt.After(cutoff) || s.rewriteErrors[id] != nil {
			continue
		}
		didArchive, err := s.archiveSessionLocked(id, sum)
		if err != nil {
			return archived, err
		}
		if didArchive {
			archived = append(archived, id)
		}
	}
	return archived, nil
}

func intersectIDSet(current map[string]struct{}, ids []string) map[string]struct{} {
	next := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if current == nil {
			next[id] = struct{}{}
			continue
		}
		if _, ok := current[id]; ok {
			next[id] = struct{}{}
		}
	}
	return next
}

func tokenize(text string) []string {
	return tokenizeLimited(text, 0)
}

func tokenizeLimited(text string, maxTokens int) []string {
	fields := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < '0' || r > '9') && r < firstUnifiedIdeograph
	})
	seen := make(map[string]struct{}, len(fields))
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if len(f) == 0 {
			continue
		}
		if _, ok := seen[f]; ok {
			continue
		}
		seen[f] = struct{}{}
		out = append(out, f)
		if maxTokens > 0 && len(out) >= maxTokens {
			break
		}
	}
	return out
}

func sanitizeUniqueSessionIDs(sessionIDs []string) []string {
	cleanIDs := make([]string, 0, len(sessionIDs))
	seen := make(map[string]struct{}, len(sessionIDs))
	for _, raw := range sessionIDs {
		sid := sanitizeID(raw)
		if sid == "" {
			continue
		}
		if _, exists := seen[sid]; exists {
			continue
		}
		seen[sid] = struct{}{}
		cleanIDs = append(cleanIDs, sid)
	}
	return cleanIDs
}
