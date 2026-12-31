package clef

import (
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

func requireSessionSnapshot(t *testing.T, g *Gateway, id string) *clefpb.Session {
	t.Helper()
	session := g.sessionSnapshot(id)
	if session == nil {
		t.Fatalf("missing session snapshot for %q", id)
	}
	return session
}

func editFixtureSession(t *testing.T, g *Gateway, id string, edit func(*clefpb.Session)) {
	t.Helper()
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	session := g.sessionsMeta[id]
	if session == nil {
		t.Fatalf("missing fixture session %q", id)
	}
	edit(session)
}

func editFixtureProposal(t *testing.T, store *orchestration.Store, id string, edit func(*clefpb.SubagentActivity)) {
	t.Helper()
	item := store.Proposal(id)
	if item == nil || item.Proposal == nil {
		t.Fatalf("missing fixture proposal %q", id)
	}
	edit(item)
	store.ImportSubagents(map[string]statefile.Messages[*clefpb.SubagentActivity]{item.ParentSessionId: {item}})
}
