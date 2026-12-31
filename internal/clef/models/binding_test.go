package models

import "testing"

func TestBindingRejectsDecisionCredentialsBeforeLookup(t *testing.T) {
	const id = "decision-openai-sample"
	providers := Providers{id: {ID: id, BaseURL: "https://api.openai.com", Enabled: true, ConnectorType: DecisionConnector}}
	routed := DefaultRouting()
	for cli := range routed {
		route := routed[cli]
		route.Mode, route.ProviderID = "maas", id
		routed[cli] = route
		spec := routed.Binding(providers, "", cli, "auto", func(string) string {
			t.Fatal("lookup of a dedicated key for " + cli)
			return ""
		})
		if spec.APIKey != "" || spec.RootURL != "" {
			t.Fatal("dedicated provider reached a CLI")
		}
		if cli == "dsh" {
			if spec.Mode != "maas" {
				t.Fatal("missing DSH provider switched accounts")
			}
			var args []string
			if _, err := ApplyBinding(spec, map[string]string{}, &args); err == nil {
				t.Fatal("allowed a missing managed provider")
			}
			continue
		}
		if spec.Mode != "native" {
			t.Fatal("wrong native fallback for " + cli)
		}
	}
}

func TestBindingUsesConfiguredChatProvider(t *testing.T) {
	const id = "chat"
	providers := Providers{id: {ID: id, BaseURL: "https://api.openai.com", RootURL: "https://api.openai.com", Enabled: true}}
	routes := Routing{"codex": {Mode: "maas", ProviderID: id, DefaultModel: "default"}}
	spec := routes.Binding(providers, t.TempDir(), "codex", "  ", func(provider string) string {
		if provider != id {
			t.Fatalf("wrong provider %q", provider)
		}
		return "chat-key"
	})
	if spec.Mode != "maas" || spec.APIKey != "chat-key" || spec.SelectedModel != "default" {
		t.Fatal("ordinary provider binding changed")
	}
}
