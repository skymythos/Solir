package clef

import (
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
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

func editFixtureProposal(t *testing.T, store *OrchestrationStore, id string, edit func(*clefpb.SubagentActivity)) {
	t.Helper()
	store.mu.Lock()
	defer store.mu.Unlock()
	item := store.subagents[id]
	if item == nil || item.Proposal == nil {
		t.Fatalf("missing fixture proposal %q", id)
	}
	edit(item)
}
