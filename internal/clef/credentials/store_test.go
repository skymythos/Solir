package credentials

import (
	"strings"
	"testing"
)

func TestDecisionCredentialGenerationAndVisibility(t *testing.T) {
	const provider = "decision-google-project"
	const secret = "fixture-dedicated-key"
	slot := MaasSecretKey(provider)
	store := NewRuntimeSecretStore()
	store.Apply(map[string]string{
		" " + slot + " ":                secret,
		"DOCUMENTS_TOKEN":               "fixture-public-tool-key",
		MaasSecretKey("chat"):           "fixture-chat-key",
		RelaySecretKeyPrefix + "sample": "fixture-relay-key",
	}, nil)
	value, first := store.Provider(provider)
	if first == 0 || value != secret {
		t.Fatal("dedicated access did not read the configured key")
	}
	if _, ok := store.Get(" " + slot + " "); ok || store.Snapshot()[slot] != "" {
		t.Fatal("dedicated key reached a tool or relay lookup")
	}
	env := make(map[string]string)
	AddEnvironment(env, store.Snapshot())
	if len(env) != 1 || env["DOCUMENTS_TOKEN"] != "fixture-public-tool-key" {
		t.Fatal("invalid tool environment")
	}
	scrubber := NewSecretScrubber()
	scrubber.SetSecrets(store.Values())
	if strings.Contains(scrubber.ScrubString("received "+secret), secret) {
		t.Fatal("dedicated key was omitted from output scrubbing")
	}
	store.Apply(map[string]string{slot: secret, "DOCUMENTS_TOKEN": "another"}, nil)
	if store.ProviderVersion(provider) != first {
		t.Fatal("unrelated refresh revoked the current credential")
	}
	store.Apply(nil, []string{slot})
	if store.ProviderVersion(provider) != 0 || store.ProviderKey(provider) != "" {
		t.Fatal("deletion retained a valid credential")
	}
	store.Apply(map[string]string{slot: secret}, nil)
	if store.ProviderVersion(provider) <= first {
		t.Fatal("restoring a key resumed its old generation")
	}
}
