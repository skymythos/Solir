package plugins

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestViewerContract(t *testing.T) {
	manifest := builtinCatalogManifests()[0]
	normalized, err := normalizeManifest(manifest)
	if err != nil || len(normalized.Viewers) != 3 {
		t.Fatalf("catalog viewers: %+v %v", normalized, err)
	}
	mixed := manifest
	mixed.Panels = builtinCatalogManifests()[1].Panels
	if _, err := normalizeManifest(mixed); !errors.Is(err, ErrViewer) {
		t.Fatalf("file consent authorized a workspace panel: %v", err)
	}
	mixed.Capabilities = []string{"file_viewer", "workspace_read"}
	if _, err := normalizeManifest(mixed); err != nil {
		t.Fatalf("explicit workspace access denied: %v", err)
	}
	sample := normalized.Viewers[0]
	for _, invalid := range []FileViewer{
		{ID: sample.ID, Title: "Data", Extensions: []string{"*"}, Format: "json"},
		{ID: sample.ID, Title: "Data", Extensions: []string{".txt"}, Format: "script"},
		{ID: "../", Title: "Data", Extensions: []string{".json"}, Format: "json"},
	} {
		if _, err := normalizeViewers([]FileViewer{invalid}, manifest); err == nil {
			t.Fatal(invalid)
		}
	}
	if _, err := normalizeViewers([]FileViewer{sample, sample}, manifest); err == nil {
		t.Fatal("duplicate viewer")
	}
	if _, _, err := normalizeViewerResult("table", []byte(`[["header"],["a","b"]]`)); err == nil {
		t.Fatal("malformed table")
	}
	if _, _, err := normalizeViewerResult("json", []byte("not json")); err == nil {
		t.Fatal("invalid json")
	}
}

func TestViewerUsesOnlyApprovedFile(t *testing.T) {
	reg, _, _ := openTestRegistry(t, nil)
	entry := findPluginEntry(reg.List(), "solir.data-explorer")
	if len(entry.GetViewers()) != 3 || entry.GetViewers()[0].GetKey() != "" {
		t.Fatal("catalog leaked runnable grants")
	}
	req := &clefpb.PluginInstallRequest{PluginId: entry.GetId(), ConsentFingerprint: entry.GetPermissionFingerprint()}
	active, err := reg.Install(req)
	if err != nil {
		t.Fatal(err)
	}
	viewers := active.GetViewers()
	if len(viewers) != 3 {
		t.Fatalf("installed viewer count: %d", len(viewers))
	}
	key := viewers[0].GetKey()
	if reg.SuggestedViewer(".jsonl", "") != key || !reg.HasViewer(key, ".jsonl") || reg.HasViewer(key, ".txt") {
		t.Fatal("mismatched extensions")
	}
	if _, _, err := reg.RunWorker(t.Context(), entry.GetId(), t.TempDir(), nil); err == nil {
		t.Fatal("direct worker access")
	}
	kind, content, err := reg.ViewFile(t.Context(), key, ".jsonl", []byte("{\"v\":1}\n{\"v\":2}"))
	if errors.Is(err, sandbox.ErrOfflineUnavailable) {
		return
	}
	if err != nil || kind != "json" || !json.Valid([]byte(content)) {
		t.Fatalf("render json lines: %q %v", content, err)
	}
	table := viewers[1].GetKey()
	format, csv, err := reg.ViewFile(t.Context(), table, ".csv", []byte("item,total\n\"tea, iced\",2\n"))
	if err != nil || format != "table" || csv != `[["item","total"],["tea, iced","2"]]` {
		t.Fatalf("render csv: %q %v", csv, err)
	}
	if _, err := reg.Toggle(entry.GetId(), false); err != nil {
		t.Fatal(err)
	}
	if reg.SuggestedViewer(".jsonl", key) != "" {
		t.Fatal("suggested disabled viewer")
	}
	renewed, err := reg.Toggle(entry.GetId(), true)
	if err != nil {
		t.Fatal(err)
	}
	viewers = renewed.GetViewers()
	if len(viewers) != 3 {
		t.Fatalf("reactivated viewer count: %d", len(viewers))
	}
	renewedKey := viewers[0].GetKey()
	if renewedKey == "" || renewedKey == key || reg.HasViewer(key, ".json") {
		t.Fatal("reactivated stale grant")
	}
	if err := os.WriteFile(filepath.Join(reg.pluginDir(entry.GetId()), builtinWorkerEntrypoint), []byte("changed"), 0700); err != nil {
		t.Fatal(err)
	}
	if reg.HasViewer(renewedKey, ".json") {
		t.Fatal("accepted replaced worker")
	}
}
