package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	"github.com/SkyMythos-ai/skybot/internal/clef"
)

func TestMigrateLegacyMaasKeysPersistsAndDeletesPlaintextFile(t *testing.T) {
	solirHome := t.TempDir()
	metaDir := filepath.Join(solirHome, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	legacyPath := filepath.Join(metaDir, "maas_keys.json")
	legacyJSON := `{"prov-apigo":"sk-legacy-apigo-123","prov-existing":"sk-legacy-should-skip","":"ignored"}`
	if err := os.WriteFile(legacyPath, []byte(legacyJSON), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}

	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatalf("auth.Open: %v", err)
	}
	gw, err := clef.NewGateway(clef.GatewayConfig{
		SolirHome: solirHome,
		UserHome:  solirHome,
		Auth:      authMgr,
		Bus:       bus.NewEventBus(16),
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	gw.ApplyHostSecrets(map[string]string{
		clef.MaasSecretKey("prov-existing"): "sk-keychain-existing",
	}, nil)

	var persisted map[string]string
	gw.SetPersistHostSecrets(func(setMap map[string]string, _ []string) {
		persisted = setMap
	})

	migrateLegacyMaasKeys(solirHome, gw)

	if _, err := os.Stat(legacyPath); !os.IsNotExist(err) {
		t.Fatalf("expected legacy maas_keys.json to be removed, err=%v", err)
	}
	if len(persisted) != 1 || persisted[clef.MaasSecretKey("prov-apigo")] != "sk-legacy-apigo-123" {
		t.Fatalf("unexpected persisted map: %+v", persisted)
	}
	secrets := gw.RuntimeSecrets()
	if secrets[clef.MaasSecretKey("prov-apigo")] != "sk-legacy-apigo-123" {
		t.Fatalf("expected migrated secret in gateway runtime store, got %+v", secrets)
	}
	if secrets[clef.MaasSecretKey("prov-existing")] != "sk-keychain-existing" {
		t.Fatalf("expected existing keychain secret preserved, got %+v", secrets)
	}
}
