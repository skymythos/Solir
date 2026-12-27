package clef

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	maxSearchQueryBytes = 1024
	maxSessionMatches   = 10000
)

const (
	findPageSize   = 500
	maxFindMatches = 1000
)

type conversationPattern struct {
	expression *regexp.Regexp
	whole      bool
}

func parseConversationPattern(in *clefpb.SessionSearchRequest) (conversationPattern, error) {
	if len(in.Query) > maxSearchQueryBytes || in.Query == "" {
		return conversationPattern{}, errors.New("invalid search length")
	}
	pattern := in.Query
	if !in.Regex {
		pattern = regexp.QuoteMeta(pattern)
	}
	if !in.CaseSensitive {
		pattern = "(?i)" + pattern
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return conversationPattern{}, errors.New("invalid regular expression")
	}
	return conversationPattern{expression: re, whole: in.WholeWord}, nil
}

func findLimit(requested int32) int {
	if requested <= 0 {
		return maxFindMatches
	}
	return min(int(requested), maxFindMatches)
}

func (g *Gateway) findInSession(ctx context.Context, in *clefpb.SessionSearchRequest) (*clefpb.SessionSearchResponse, error) {
	pattern, err := parseConversationPattern(in)
	if err != nil {
		return nil, err
	}
	sid := in.SessionId
	if host := g.sshHostForWorkspace("", sid); host != "" {
		var result clefpb.SessionSearchResponse
		if err := g.proxySSHOp(ctx, host, clefpb.ClefOp_CLEF_OP_SESSION_SEARCH, in, &result); err != nil {
			return nil, err
		}
		return &result, nil
	}
	if _, remote := g.isRemoteSession(sid); remote {
		return nil, errors.New("history search unavailable for this host")
	}
	events, sum, err := g.cfg.Sessions.Page(sid, in.BeforeSeq, in.ExpectedEpoch, findPageSize+1)
	if errors.Is(err, sessionlog.ErrHistoryChanged) {
		return nil, historyChanged()
	}
	if err != nil {
		return nil, err
	}
	result := &clefpb.SessionSearchResponse{Epoch: sum.Epoch}
	if len(events) > findPageSize {
		events = events[1:]
		result.NextBeforeSeq = events[0].Seq
	}
	limit := findLimit(in.Limit)
	for _, event := range slices.Backward(events) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		block := envelopeToStreamBlock(event, sum.CLI)
		pattern.appendMatches(result, block, event.Seq, limit)
		if result.Truncated {
			break
		}
	}
	return result, nil
}

func wordCharacter(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r) || r == '_'
}

func (p conversationPattern) matches(text string, start, end int) bool {
	if start == end {
		return false
	}
	if !p.whole {
		return true
	}
	left, _ := utf8.DecodeLastRuneInString(text[:start])
	right, _ := utf8.DecodeRuneInString(text[end:])
	return !wordCharacter(left) && !wordCharacter(right)
}

func characterCount(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

func matchContext(s string, start, end int) string {
	first := max(0, start-68)
	for first < start && !utf8.RuneStart(s[first]) {
		first++
	}
	last := min(len(s), min(end, start+168)+68)
	for last < len(s) && !utf8.RuneStart(s[last]) {
		last++
	}
	return strings.Join(strings.Fields(s[first:last]), " ")
}

func (p conversationPattern) appendMatches(result *clefpb.SessionSearchResponse, b *clefpb.StreamBlock, seq int64, limit int) {
	text := b.Content
	if text == "" {
		text = firstActivityLabel(b)
	}
	matches := p.expression.FindAllStringIndex(text, 10001)
	hits := make([]*clefpb.SessionSearchHit, 0, min(len(matches), limit))
	offset, last := 0, 0
	for _, bounds := range matches {
		start, end := bounds[0], bounds[1]
		if !p.matches(text, start, end) {
			continue
		}
		offset += characterCount(text[last:start])
		length := characterCount(text[start:end])
		hits = append(hits, &clefpb.SessionSearchHit{
			SessionId: b.SessionId, BlockId: b.Id, TurnId: b.GetMeta().GetTurnId(), EventSeq: seq, Epoch: result.Epoch,
			Offset: clampInt32(offset), Length: clampInt32(length), Snippet: matchContext(text, start, end),
		})
		offset += length
		last = end
	}
	slices.Reverse(hits)
	room := limit - len(result.Hits)
	if len(hits) > room || len(matches) > maxSessionMatches {
		result.Truncated = true
		result.NextBeforeSeq = 0
	}
	result.Hits = append(result.Hits, hits[:min(room, len(hits))]...)
}

func firstActivityLabel(b *clefpb.StreamBlock) string {
	if b.Title != "" {
		return b.Title
	}
	if cmd := b.GetMeta().GetCommand(); cmd != "" {
		return cmd
	}
	return b.GetMeta().GetFilePath()
}

func resourceBlocks(blocks []*clefpb.StreamBlock) []*clefpb.StreamBlock {
	out := blocks[:0]
	for _, b := range blocks {
		if b.Role == clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER || b.GetMeta().GetIsError() {
			continue
		}
		switch b.Kind {
		case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL, clefpb.StreamBlockKind_STREAM_BLOCK_KIND_ARTIFACT, clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF:
		case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT:
			if !strings.Contains(b.Content, "](") && !strings.Contains(b.Content, "://") && b.GetMeta().GetToolKind() == "" {
				continue
			}
		default:
			continue
		}
		b.Content = activityExcerpt(b)
		b.Title = shortActivityText(b.Title, 320)
		if b.Meta != nil {
			b.Meta.Command = shortActivityText(b.Meta.Command, 1200)
		}
		out = append(out, b)
	}
	return out
}

var activityLinks = regexp.MustCompile(`(?i)!?\[[^\]\n]{0,240}\]\((?:<[^>\n]+>|[^\s)]+)\)|https?://[^\s<>"'\x60)\]]+`)

func activityExcerpt(b *clefpb.StreamBlock) string {
	const limit = 4096
	if len(b.Content) <= limit {
		return b.Content
	}
	if b.Kind != clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT && b.Kind != clefpb.StreamBlockKind_STREAM_BLOCK_KIND_ARTIFACT && b.GetMeta().GetToolKind() != "web_search" {
		return shortActivityText(b.Content, limit)
	}
	var links strings.Builder
	for _, link := range activityLinks.FindAllString(b.Content, 100) {
		if len(link) > limit || links.Len()+len(link)+1 > limit {
			continue
		}
		links.WriteString(link)
		links.WriteByte('\n')
	}
	return links.String()
}

func shortActivityText(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	for !utf8.RuneStart(s[limit]) {
		limit--
	}
	return s[:limit]
}
