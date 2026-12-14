package clef

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

func TestPluginsRunActionBuiltinInstallToggleSyncAndRejections(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	projDir := filepath.Join(userHome, "action-demo-repo")
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projDir, "README.md"), []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-action"] = &clefpb.Project{Id: "proj-action", Name: "Action Demo", Dir: projDir}
	gw.stateMu.Unlock()

	listMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_LIST, &clefpb.PluginsListRequest{})
	if err != nil {
		t.Fatal(err)
	}
	var benchEntry *clefpb.PluginEntry
	for _, entry := range listMsg.(*clefpb.PluginsListResponse).GetPlugins() {
		if entry.GetId() == "solir.benchmark-runner" {
			benchEntry = entry
			break
		}
	}
	if benchEntry == nil {
		t.Fatal("missing solir.benchmark-runner in catalog list")
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION, &clefpb.PluginRunActionRequest{
		PluginId:  "solir.benchmark-runner",
		Action:    "run_benchmark",
		ProjectId: "proj-action",
	}); err == nil {
		t.Fatal("expected uninstalled plugin action to fail")
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_INSTALL, &clefpb.PluginInstallRequest{
		PluginId:           benchEntry.GetId(),
		ConsentFingerprint: benchEntry.GetPermissionFingerprint(),
	}); err != nil {
		t.Fatalf("install benchmark-runner: %v", err)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_TOGGLE, &clefpb.PluginToggleRequest{
		PluginId: benchEntry.GetId(),
		Enabled:  false,
	}); err != nil {
		t.Fatalf("disable benchmark-runner: %v", err)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION, &clefpb.PluginRunActionRequest{
		PluginId:  benchEntry.GetId(),
		Action:    "run_benchmark",
		ProjectId: "proj-action",
	}); err == nil {
		t.Fatal("expected disabled plugin action to be rejected")
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_TOGGLE, &clefpb.PluginToggleRequest{
		PluginId: benchEntry.GetId(),
		Enabled:  true,
	}); err != nil {
		t.Fatalf("enable benchmark-runner: %v", err)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION, &clefpb.PluginRunActionRequest{
		PluginId:  benchEntry.GetId(),
		Action:    "undeclared_action",
		ProjectId: "proj-action",
	}); err == nil {
		t.Fatal("expected undeclared action to be rejected")
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION, &clefpb.PluginRunActionRequest{
		PluginId:    benchEntry.GetId(),
		PanelId:     "wrong-panel-id",
		Action:      "run_benchmark",
		ProjectId:   "proj-action",
		PayloadJson: "{}",
	}); err == nil {
		t.Fatal("expected undeclared panel_id to be rejected")
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION, &clefpb.PluginRunActionRequest{
		PluginId:    benchEntry.GetId(),
		Action:      "run_benchmark",
		ProjectId:   "proj-action",
		PayloadJson: "{not-valid-json",
	}); err == nil {
		t.Fatal("expected malformed payload_json to be rejected")
	}

	busCh, unsub := gw.cfg.Bus.Subscribe()
	defer unsub()

	runMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION, &clefpb.PluginRunActionRequest{
		PluginId:    benchEntry.GetId(),
		Action:      "run_benchmark",
		ProjectId:   "proj-action",
		PayloadJson: `{"mode":"quick"}`,
	})
	if err != nil {
		t.Fatalf("CLEF_OP_PLUGINS_RUN_ACTION failed: %v", err)
	}
	resp := runMsg.(*clefpb.PluginRunActionResponse)
	if resp.GetPluginId() != benchEntry.GetId() || resp.GetPanelId() != "benchmark-runner-sidebar" || resp.GetAction() != "run_benchmark" {
		t.Fatalf("unexpected response identity: %+v", resp)
	}
	if resp.GetExitCode() != 0 {
		t.Fatalf("expected exit_code 0, got %d (stderr=%q)", resp.GetExitCode(), resp.GetStderr())
	}
	if !strings.Contains(resp.GetStdout(), `"plugin":"solir.benchmark-runner"`) || !strings.Contains(resp.GetStdout(), `"workspace_entries":1`) {
		t.Fatalf("unexpected worker stdout: %q", resp.GetStdout())
	}
	if !json.Valid([]byte(resp.GetA2UiSurfaceJson())) || !strings.Contains(resp.GetA2UiSurfaceJson(), `"surface":"sidebar_panel"`) {
		t.Fatalf("expected parsed a2ui_surface_json, got %q", resp.GetA2UiSurfaceJson())
	}

	select {
	case ev := <-busCh:
		if clefpb.SyncTopic(ev.Topic) != clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY {
			t.Fatalf("expected SYNC_TOPIC_EXTENSIBILITY, got %v", clefpb.SyncTopic(ev.Topic))
		}
		if clefpb.SyncDeltaOp(ev.DeltaOp) != clefpb.SyncDeltaOp_SYNC_DELTA_OP_PLUGIN_ACTION_RESULT {
			t.Fatalf("expected SYNC_DELTA_OP_PLUGIN_ACTION_RESULT, got %v", clefpb.SyncDeltaOp(ev.DeltaOp))
		}
		var deltaResp clefpb.PluginRunActionResponse
		if err := proto.Unmarshal(ev.RawProto, &deltaResp); err != nil {
			t.Fatalf("unmarshal sync delta payload: %v", err)
		}
		if deltaResp.GetPluginId() != benchEntry.GetId() || deltaResp.GetA2UiSurfaceJson() != resp.GetA2UiSurfaceJson() {
			t.Fatalf("sync delta mismatch: got %+v want %+v", &deltaResp, resp)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SYNC_DELTA_OP_PLUGIN_ACTION_RESULT")
	}
}

func TestPluginsRunActionScrubsSecretsParsesStructuredJSONAndPropagatesExitCode(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	secretVal := "sk-plugin-action-secret-99999"
	gw.scrubber.SetSecrets([]string{secretVal})

	workDir := filepath.Join(userHome, "custom-plugin-ws")
	if err := os.MkdirAll(workDir, 0o700); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-custom"] = &clefpb.Project{Id: "proj-custom", Name: "Custom", Dir: workDir}
	gw.stateMu.Unlock()

	workerPath := filepath.Join(workDir, "custom_worker.sh")
	script := `#!/bin/sh
set -eu
if [ "$1" = "fail_action" ]; then
  printf 'stderr-secret=%s\n' "` + secretVal + `" >&2
  exit 7
fi
printf '{"action":"%s","panel":"%s","arg2":"%s","secret":"%s","a2ui_surface_json":{"surface":"custom_card","payload":%s}}\n' "$SOLIR_PLUGIN_ACTION" "$SOLIR_PLUGIN_PANEL_ID" "$2" "` + secretVal + `" "$SOLIR_PLUGIN_PAYLOAD_JSON"
printf 'diag-secret=%s\n' "` + secretVal + `" >&2
`
	if err := os.WriteFile(workerPath, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}

	edSeed := sha256.Sum256([]byte("clef-custom-action-ed25519"))
	edPriv := ed25519.NewKeyFromSeed(edSeed[:])
	mlSeed := sha256.Sum256([]byte("clef-custom-action-mldsa87"))
	_, mlPriv := plugins.GenerateDeterministicMLDSA87Key(mlSeed)

	manifest := plugins.PluginManifest{
		ID:               "acme.custom-action-worker",
		Name:             "Custom Action Worker",
		Version:          "1.0.0",
		Capabilities:     []string{"workspace_read", "sandbox_exec"},
		WorkerEntrypoint: workerPath,
		WorkerSHA256:     auth.ComputeContentSHA256([]byte(script)),
		Panels: []plugins.PluginPanelSpec{
			{
				ID:      "custom-panel",
				Title:   "Custom Panel",
				Slot:    plugins.PanelSlotWorkbenchTab,
				Actions: []string{"inspect_payload", "fail_action"},
			},
		},
	}
	bundle, err := plugins.SignLocalBundle(edPriv, mlPriv, manifest)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_INSTALL, &clefpb.PluginInstallRequest{
		PluginId:           manifest.ID,
		ManifestJson:       bundle.ManifestJSON,
		Ed25519SigHex:      bundle.Ed25519SigHex,
		MlDsa_87SigHex:     bundle.MLDSA87SigHex,
		Ed25519PubHex:      bundle.Ed25519PubHex,
		MlDsa_87PubHex:     bundle.MLDSA87PubHex,
		ConsentFingerprint: auth.CanonicalPermissionFingerprint(manifest.Capabilities),
	}); err != nil {
		t.Fatalf("install custom plugin: %v", err)
	}

	okMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION, &clefpb.PluginRunActionRequest{
		PluginId:    manifest.ID,
		PanelId:     "custom-panel",
		Action:      "inspect_payload",
		ProjectId:   "proj-custom",
		Args:        []string{"extra-flag"},
		PayloadJson: `{"target":"alpha"}`,
	})
	if err != nil {
		t.Fatalf("run inspect_payload: %v", err)
	}
	okResp := okMsg.(*clefpb.PluginRunActionResponse)
	if okResp.GetExitCode() != 0 {
		t.Fatalf("expected exit_code 0, got %d (stderr=%q)", okResp.GetExitCode(), okResp.GetStderr())
	}
	if strings.Contains(okResp.GetStdout(), secretVal) || strings.Contains(okResp.GetStderr(), secretVal) {
		t.Fatalf("secret leaked in scrubbed output: stdout=%q stderr=%q", okResp.GetStdout(), okResp.GetStderr())
	}
	if !strings.Contains(okResp.GetStdout(), "[REDACTED]") || !strings.Contains(okResp.GetStderr(), "[REDACTED]") {
		t.Fatalf("expected [REDACTED] markers in scrubbed output: stdout=%q stderr=%q", okResp.GetStdout(), okResp.GetStderr())
	}
	if !strings.Contains(okResp.GetStdout(), `"arg2":"extra-flag"`) {
		t.Fatalf("expected extra arg propagated to worker: %q", okResp.GetStdout())
	}
	wantA2UI := `{"payload":{"target":"alpha"},"surface":"custom_card"}`
	if okResp.GetA2UiSurfaceJson() != wantA2UI {
		t.Fatalf("unexpected structured a2ui_surface_json: got %q want %q", okResp.GetA2UiSurfaceJson(), wantA2UI)
	}

	failMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION, &clefpb.PluginRunActionRequest{
		PluginId:  manifest.ID,
		Action:    "fail_action",
		ProjectId: "proj-custom",
	})
	if err != nil {
		t.Fatalf("expected non-zero exit code to return response instead of RPC error: %v", err)
	}
	failResp := failMsg.(*clefpb.PluginRunActionResponse)
	if failResp.GetExitCode() != 7 {
		t.Fatalf("expected exit_code 7, got %d", failResp.GetExitCode())
	}
	if strings.Contains(failResp.GetStderr(), secretVal) || !strings.Contains(failResp.GetStderr(), "[REDACTED]") {
		t.Fatalf("expected scrubbed stderr on non-zero exit, got %q", failResp.GetStderr())
	}
}
