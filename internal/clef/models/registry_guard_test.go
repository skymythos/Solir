package models

import "testing"

func TestProviderSnapshotOmitsMissingRecords(t *testing.T) {
	original := &Provider{ID: "chat", MaskedAPIKey: "masked"}
	providers := Providers{"chat": original, "gone": nil}
	snapshot := providers.Snapshot()
	if len(snapshot) != 1 || snapshot[0] == nil || snapshot[0].ID != original.ID || snapshot[0].MaskedAPIKey != "" || original.MaskedAPIKey != "masked" {
		t.Fatal("snapshot retained a missing record, exposed a credential or modified the source")
	}
}

func TestRestoreRequiresDestinationForSavedRoutes(t *testing.T) {
	providers := Providers{}
	prior := Routing{"dsh": {Mode: "maas", ProviderID: "gone"}}
	saved := []*Provider{{ID: "chat"}}
	if err := providers.Restore(saved, nil, prior); err == nil || len(providers) != 0 {
		t.Fatal("restored providers without their saved routes")
	}
	if err := providers.Restore(saved, nil, nil); err != nil || providers.Chat("chat") == nil {
		t.Fatalf("provider-only restore failed: %v", err)
	}
	routes := DefaultRouting()
	if err := providers.Restore(nil, routes, prior); err != nil || routes["dsh"] != prior["dsh"] {
		t.Fatalf("lost a missing provider route: %v", err)
	}
}

func TestRevokeProviderKeepsPreviousPolicies(t *testing.T) {
	off := Rule{Mode: Off}
	removed := Rule{Mode: Shadow, Provider: "removed"}
	kept := Rule{Mode: Active, Provider: "kept"}
	old := Preferences{Revision: 2, Policies: map[string]Policy{
		"":        {ThreadRouting: removed, PRReview: kept},
		"project": {PRReview: removed, Complexity: removed},
	}}
	next := old.WithoutProvider(removed.Provider)
	if next.Revision != 3 || next.Route("", ThreadRouting) != off || next.Route("project", PRReview) != off || next.Route("project", Complexity) != off || next.Route("", PRReview) != kept {
		t.Fatal("did not revoke only the matching routes in one revision")
	}
	if old.Route("", ThreadRouting) != removed || old.Route("project", PRReview) != removed || next.WithoutProvider(removed.Provider).Revision != next.Revision {
		t.Fatal("revocation changed a prior snapshot or repeated a completed change")
	}
}
