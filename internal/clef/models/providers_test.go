package models

import (
	"errors"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
)

func TestDedicatedCatalogAccess(t *testing.T) {
	for service, endpoint := range map[string]string{
		"typesafe": "https://api.typesafe.ai/v1",
		"google":   "https://generativelanguage.googleapis.com/v1beta",
		"openai":   "https://api.openai.com/v1",
	} {
		t.Run(service, func(t *testing.T) {
			id := "decision-" + service + "-sample"
			p := Providers{}
			in := &clefpb.UpsertMaasProviderRequest{Id: id, BaseUrl: endpoint, ConnectorType: DecisionConnector, Enabled: true, AutoSync: true}
			if _, _, err := p.Upsert(in); !errors.Is(err, ErrDecisionOnly) || len(p) != 0 {
				t.Fatalf("auto-sync accepted: %v", err)
			}
			in.AutoSync = false
			if _, _, err := p.Upsert(in); err != nil {
				t.Fatal(err)
			}
			routes := DefaultRouting()
			if err := routes.Configure(p, &clefpb.SetMaasCliRoutingRequest{Cli: "codex", Mode: "maas", ProviderId: id}); !errors.Is(err, ErrDecisionOnly) {
				t.Fatal("assigned a decision provider to chat")
			}
			if d, err := p.Discovery(id); d != nil || !errors.Is(err, ErrDecisionOnly) {
				t.Fatal("permitted decision provider discovery")
			}
			if err := ApplyAssignments(p[id], &clefpb.UpdateMaasAssignmentsRequest{}); !errors.Is(err, ErrDecisionOnly) {
				t.Fatal("accepted assignments")
			}
			key := func(string) string { return "sample-only-value" }
			local := p.Proto(routes, key, true).Providers
			if len(local) != 1 || !local[0].HasApiKey || local[0].ApiKeyPreview != "" {
				t.Fatal("local credentials projection")
			}
			if len(p.Proto(routes, key, false).Providers) != 0 {
				t.Fatal("remote credentials projection")
			}
			in.ConnectorType = "generic"
			if _, _, err := p.Upsert(in); err == nil || p.Chat(id) != nil {
				t.Fatal("converted to a chat provider")
			}
		})
	}
}

func TestDiscoveryAppliesToCurrentProviderOnly(t *testing.T) {
	const id = "ordinary"
	providers := Providers{id: {ID: id, BaseURL: "https://gateway.example/v1", Enabled: true}}
	d, err := providers.Discovery(id)
	if err != nil || d == nil {
		t.Fatalf("missing discovery: %v", err)
	}
	d.models = []maas.MaasModel{{ID: "model"}}
	d.detected = "generic"
	old := providers[id]
	replacement := *old
	providers[id] = &replacement
	d.Apply(providers, true)
	if replacement.LastSyncedAt != nil || old.LastSyncedAt != nil {
		t.Fatal("stale catalog applied to a replacement")
	}
	providers[id] = old
	old.BaseURL = "https://other.example"
	d.Apply(providers, true)
	if old.LastSyncedAt != nil {
		t.Fatal("stale catalog applied to another endpoint")
	}
	old.BaseURL = d.base
	d.Apply(providers, true)
	if old.LastSyncedAt == nil || len(old.Models) != 1 || old.Models[0].ID != "model" {
		t.Fatal("current catalog not applied")
	}
}
