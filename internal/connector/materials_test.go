package connector

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func seedConnectorMaterialFixture(t *testing.T, userHome, projDir string) {
	t.Helper()
	claudeDir := filepath.Join(userHome, ".claude")
	codexDir := filepath.Join(userHome, ".codex")
	skillDir := filepath.Join(claudeDir, "skills", "audit-skill")
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(codexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(claudeDir, "CLAUDE.md"), []byte("Always run unit tests"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(codexDir, "AGENTS.md"), []byte("Keep functions small"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte("# Audit Skill\nVerify invariants."), 0o600); err != nil {
		t.Fatal(err)
	}
	claudeJSON := `{
  "mcpServers": {
    "linear": {
      "type": "sse",
      "url": "https://mcp.linear.app/sse?api_key=super-secret-query-99",
      "headers": {
        "Authorization": "Bearer linear-secret-bearer-token-1234",
        "X-Workspace-Key": "ws-secret-value-5678"
      },
      "env": {
        "LINEAR_API_TOKEN": "tok-env-secret-9999"
      }
    }
  }
}`
	if err := os.WriteFile(filepath.Join(userHome, ".claude.json"), []byte(claudeJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	codexTOML := `
[mcp_servers.github_ent]
url = "https://git.internal/mcp?token=codex-url-secret-111"

[mcp_servers.github_ent.http_headers]
Authorization = "Bearer codex-hdr-secret-222"

[mcp_servers.github_ent.env]
GH_ENTERPRISE_TOKEN = "codex-env-secret-333"
`
	if err := os.WriteFile(filepath.Join(codexDir, "config.toml"), []byte(codexTOML), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projDir, "CLAUDE.md"), []byte("Project specific rules"), 0o600); err != nil {
		t.Fatal(err)
	}
	claudeSessDir := filepath.Join(claudeDir, "projects", "demo")
	if err := os.MkdirAll(claudeSessDir, 0o755); err != nil {
		t.Fatal(err)
	}
	sessLine := `{"type":"user","cwd":` + jsonQuote(projDir) + `,"timestamp":"2026-12-15T10:00:00Z","message":{"role":"user","content":"Check auth flow"}}` + "\n" +
		`{"type":"assistant","cwd":` + jsonQuote(projDir) + `,"timestamp":"2026-12-15T10:00:05Z","message":{"role":"assistant","content":"Auth flow verified."}}` + "\n"
	if err := os.WriteFile(filepath.Join(claudeSessDir, "sess-1.jsonl"), []byte(sessLine), 0o600); err != nil {
		t.Fatal(err)
	}
}

func jsonQuote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func TestScanLocalMaterialsRequiresDiscoveryGrantAndScrubsSecrets(t *testing.T) {
	home := t.TempDir()
	projDir := filepath.Join(home, "work", "app")
	if err := os.MkdirAll(projDir, 0o755); err != nil {
		t.Fatal(err)
	}
	seedConnectorMaterialFixture(t, home, projDir)

	noGrantBundle, err := ScanLocalMaterials(MaterialScanConfig{
		UserHome:        home,
		AuthorizedDirs:  []DispatchedDirectory{{ID: "d1", Path: projDir, Label: "app"}},
		Grant:           sandbox.DiscoveryGrant{},
		IncludeSessions: true,
	})
	if err != nil {
		t.Fatalf("ScanLocalMaterials without grant: %v", err)
	}
	if noGrantBundle.DiscoveryGranted || len(noGrantBundle.Items) != 0 {
		t.Fatalf("expected 0 items without discovery grant, got granted=%v len=%d", noGrantBundle.DiscoveryGranted, len(noGrantBundle.Items))
	}

	policy, err := sandbox.OpenPolicyStore(t.TempDir(), home)
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}
	if _, err := policy.SetDiscovery(true, false); err != nil {
		t.Fatalf("SetDiscovery: %v", err)
	}
	grant, ok := policy.DiscoveryGrant()
	if !ok {
		t.Fatal("failed to issue discovery grant")
	}
	bundle, err := ScanLocalMaterials(MaterialScanConfig{
		UserHome:        home,
		AuthorizedDirs:  []DispatchedDirectory{{ID: "d1", Path: projDir, Label: "app"}},
		Grant:           grant,
		IncludeSessions: true,
	})
	if err != nil {
		t.Fatalf("ScanLocalMaterials with grant: %v", err)
	}
	if !bundle.DiscoveryGranted || len(bundle.Items) < 6 {
		t.Fatalf("expected at least 6 scanned items, got %d", len(bundle.Items))
	}
	if bundle.TotalScrubbedKeys < 4 {
		t.Fatalf("expected scrubbed keys count >= 4, got %d", bundle.TotalScrubbedKeys)
	}

	var foundSession bool
	for _, item := range bundle.Items {
		if len(item.Wire.ID) != 64 {
			t.Fatalf("expected 64-hex SHA256 ID, got %q", item.Wire.ID)
		}
		if item.Wire.Kind == "session" {
			foundSession = true
			if item.SelectedByDefault {
				t.Fatalf("expected session item to default unchecked")
			}
		} else if !item.SelectedByDefault {
			t.Fatalf("expected non-session item %s (%s) to default checked", item.Wire.Name, item.Wire.Kind)
		}
	}
	if !foundSession {
		t.Fatal("expected scanned session item")
	}

	manifestJSON, count, _, err := BuildImportManifestJSON(bundle, nil)
	if err != nil {
		t.Fatalf("BuildImportManifestJSON: %v", err)
	}
	if count != len(bundle.Items)-1 {
		t.Fatalf("expected default manifest to exclude session (%d items), got %d", len(bundle.Items)-1, count)
	}
	rawStr := string(manifestJSON)
	for _, secret := range []string{
		"super-secret-query-99",
		"linear-secret-bearer-token-1234",
		"ws-secret-value-5678",
		"tok-env-secret-9999",
		"codex-url-secret-111",
		"codex-hdr-secret-222",
		"codex-env-secret-333",
	} {
		if strings.Contains(rawStr, secret) {
			t.Fatalf("manifest leaked secret %q", secret)
		}
	}

	zipBytes, err := BuildStoredManifestZip(manifestJSON)
	if err != nil {
		t.Fatalf("BuildStoredManifestZip: %v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		t.Fatalf("open manifest archive: %v", err)
	}
	if len(zr.File) != 1 || zr.File[0].Name != "manifest.json" || zr.File[0].Method != zip.Store {
		t.Fatalf("expected single STORE manifest.json entry, got files=%+v", zr.File)
	}
	if binary.LittleEndian.Uint32(zipBytes[:4]) != 0x04034b50 || binary.LittleEndian.Uint16(zipBytes[8:10]) != 0 {
		t.Fatalf("zip local header must use STORE method and zero encryption flags for fusion-harness storedManifest()")
	}
}

func TestPushImportStagingAndWriteZip(t *testing.T) {
	var gotAuth string
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/skybot/local-connector/device/import-staging" {
			http.NotFound(w, r)
			return
		}
		gotAuth = r.Header.Get("Authorization")
		bodyBytes, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(bodyBytes, &gotBody)
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": map[string]any{
				"stagingId":  "stg-abc123",
				"deviceName": "Test Mac",
				"itemCount":  1,
				"createdAt":  "2026-12-16T01:00:00Z",
				"expiresAt":  "2026-12-16T01:15:00Z",
			},
		})
	}))
	defer srv.Close()

	mgr := &Manager{
		cfg: Config{
			GetSecret: func(key string) (string, bool) {
				if key == ClusterSecretKey("cluster-1") {
					return "device-tok-77", true
				}
				return "", false
			},
		},
		httpClient: srv.Client(),
		profiles: map[string]ClusterProfile{
			"cluster-1": {
				ClusterID:   "cluster-1",
				EndpointURL: srv.URL,
				Paired:      true,
				State:       StateOnline,
				DeviceName:  "Test Mac",
			},
		},
		activeClusterID: "cluster-1",
	}

	manifest := []byte(`{"schemaVersion":1,"items":[{"id":"` + strings.Repeat("a", 64) + `","source":"claude","name":"CLAUDE.md","kind":"instructions","text":"hello"}]}`)
	receipt, err := mgr.PushImportStaging(context.Background(), "", manifest, nil)
	if err != nil {
		t.Fatalf("PushImportStaging: %v", err)
	}
	if gotAuth != "Bearer device-tok-77" {
		t.Fatalf("expected Bearer auth header, got %q", gotAuth)
	}
	if gotBody["deviceName"] != "Test Mac" {
		t.Fatalf("unexpected request body: %+v", gotBody)
	}
	if receipt.StagingID != "stg-abc123" || receipt.ConfirmURL != srv.URL+"/my-ai/import?staged=latest" {
		t.Fatalf("unexpected receipt: %+v", receipt)
	}

	home := t.TempDir()
	solirHome := t.TempDir()
	zipBytes, err := BuildStoredManifestZip(manifest)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := WriteMaterialsZip(solirHome, home, "", zipBytes)
	if err != nil {
		t.Fatalf("WriteMaterialsZip: %v", err)
	}
	if !strings.HasPrefix(saved, filepath.Join(solirHome, "exports")) {
		t.Fatalf("unexpected saved path: %s", saved)
	}
	if _, err := WriteMaterialsZip(solirHome, home, filepath.Join(home, ".ssh", "leak.zip"), zipBytes); err == nil {
		t.Fatal("expected protected path ~/.ssh to be rejected")
	}
}
