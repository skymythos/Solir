package clef

import (
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestConversationFindBoundaries(t *testing.T) {
	text := "\U0001f310 Gate gateway GATE _gate gate\u0301 gate"
	for _, tc := range []struct {
		query               string
		exact, whole, regex bool
		limit, count        int
		truncated           bool
	}{
		{"gate", false, true, false, 20, 3, false},
		{"gate", true, true, false, 20, 1, false},
		{"gate", false, false, false, 20, 6, false},
		{"g.te", false, false, false, 20, 0, false},
		{"g.te", false, false, true, 20, 6, false},
		{"^", false, false, true, 20, 0, false},
		{"gate", false, false, false, 2, 2, true},
	} {
		pattern, err := parseConversationPattern(&clefpb.SessionSearchRequest{Query: tc.query, CaseSensitive: tc.exact, WholeWord: tc.whole, Regex: tc.regex})
		if err != nil {
			t.Fatal(err)
		}
		out := &clefpb.SessionSearchResponse{Epoch: 8}
		pattern.appendMatches(out, &clefpb.StreamBlock{Content: text, SessionId: "alpha", Id: "first"}, 14, tc.limit)
		if len(out.Hits) != tc.count || out.Truncated != tc.truncated {
			t.Fatalf("%+v got %v", tc, out)
		}
		if tc.count == 3 {
			oldest := out.Hits[2]
			if oldest.Offset != 3 || oldest.Length != 4 || oldest.EventSeq != 14 || oldest.Epoch != 8 || oldest.BlockId != "first" || oldest.SessionId != "alpha" {
				t.Fatal(oldest)
			}
		}
	}
	for _, query := range []string{"[", "", strings.Repeat("a", 1025)} {
		if _, err := parseConversationPattern(&clefpb.SessionSearchRequest{Query: query, Regex: true}); err == nil {
			t.Fatalf("invalid expression %q", query)
		}
	}
}

func TestConversationFindPagingAndSpotlight(t *testing.T) {
	g, sid := relayThread(t)
	for i := 0; i <= findPageSize; i++ {
		content := "filler"
		if i == 0 || i == findPageSize {
			content = "matchedtoken"
		}
		_, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, Type: "chat.reply", BlockKind: sessionlog.BlockText, BlockID: fmt.Sprintf("result-%d", i), Payload: map[string]string{"content": content, "role": "assistant"}})
		if err != nil {
			t.Fatal(err)
		}
	}
	input := &clefpb.SessionSearchRequest{SessionId: sid, Query: "matchedtoken"}
	first, err := g.findInSession(t.Context(), input)
	if err != nil || first.NextBeforeSeq == 0 || len(first.Hits) != 1 || first.Hits[0].BlockId != "result-500" {
		t.Fatalf("first %v %v", first, err)
	}
	input.ExpectedEpoch = first.Epoch
	input.BeforeSeq = first.NextBeforeSeq
	second, err := g.findInSession(t.Context(), input)
	if err != nil || second.NextBeforeSeq != 0 || len(second.Hits) != 1 || second.Hits[0].BlockId != "result-0" {
		t.Fatalf("second %v %v", second, err)
	}
	input.ExpectedEpoch++
	if _, err = g.findInSession(t.Context(), input); err == nil {
		t.Fatal("old cursor accepted")
	}
	hits, err := g.cfg.Sessions.SearchSessionsWithSnippets("matchedtoken", 10)
	if err != nil || len(hits) != 1 || hits[0].BlockID != "result-500" || hits[0].EventSeq != first.Hits[0].EventSeq {
		t.Fatalf("spotlight: %v %v", hits, err)
	}
}

func TestConversationResourcesProjection(t *testing.T) {
	const text = clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT
	rows := resourceBlocks([]*clefpb.StreamBlock{
		{Kind: text, Content: "https://example.org/user", Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER},
		{Kind: text, Content: "https://example.org/failed", Meta: &clefpb.StreamBlockMeta{IsError: true}},
		{Kind: text, Content: "simple answer"},
		{Kind: text, Content: "[docs](https://example.org)" + strings.Repeat("\U0001f310", 4096) + "[report](./report.pdf)"},
		{Kind: text, Content: "http://localhost:3001"},
		{Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF},
	})
	if len(rows) != 3 || !utf8.ValidString(rows[0].Content) || len(rows[0].Content) > 4096 || !strings.Contains(rows[0].Content, "[report](./report.pdf)") {
		t.Fatalf("unexpected projection %d", len(rows))
	}
}

func TestConversationHistoryPreviewAnchorsTheWholeQuery(t *testing.T) {
	g, sid := relayThread(t)
	for i := range 212 {
		content := fmt.Sprintf("Question %03d", i)
		if i == 211 {
			content = "Only the number 004"
		}
		_, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, Type: "chat.reply", BlockKind: sessionlog.BlockText, BlockID: fmt.Sprintf("block-%d", i), Payload: map[string]string{"content": content}})
		if err != nil {
			t.Fatal(err)
		}
	}
	hits, err := g.cfg.Sessions.SearchSessionsWithSnippets("question 004", 10)
	if err != nil || len(hits) != 1 || hits[0].BlockID != "block-4" || hits[0].Snippet != "Question 004" {
		t.Fatalf("different preview and jump: %+v %v", hits, err)
	}
	hits, err = g.cfg.Sessions.SearchSessionsWithSnippets("Question number", 10)
	if err != nil || len(hits) != 0 {
		t.Fatalf("unrelated terms across messages matched: %v %v", hits, err)
	}
}

func TestProcessOutputRequiresExactCommandOrigin(t *testing.T) {
	p := &clefpb.SessionProcess{Command: "dev", Cwd: "/repo"}
	block := &clefpb.StreamBlock{Id: "blk-tool-r1-cmd-9", Meta: &clefpb.StreamBlockMeta{TurnId: "r1", Command: "dev", Cwd: "/repo"}}
	if !matchesProcessBlock(p, block, "cmd-9") || matchesProcessBlock(p, block, "9") || matchesProcessBlock(p, block, "") {
		t.Fatal("only the exact item can identify a process")
	}
	block.Meta.TurnId = "r2"
	if matchesProcessBlock(p, block, "cmd-9") {
		t.Fatal("mismatched turn")
	}
	block.Meta.TurnId = "r1"
	block.Meta.Cwd = "/other"
	if matchesProcessBlock(p, block, "cmd-9") {
		t.Fatal("mismatched working directory")
	}
}
