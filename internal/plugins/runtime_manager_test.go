package plugins

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"strings"
	"sync"
	"testing"

	"go.uber.org/goleak"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
)

type fakePluginRuntime struct {
	id         string
	mu         sync.Mutex
	started    bool
	lastConfig map[string]string
	lastSecret string
	reconfigN  int
}

func (f *fakePluginRuntime) ID() string { return f.id }

func (f *fakePluginRuntime) Start(_ context.Context, cfg map[string]string, getSecret func(string) (string, bool)) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.started = true
	f.lastConfig = cfg
	f.lastSecret, _ = getSecret("solir.plugin.fake.token")
	return nil
}

func (f *fakePluginRuntime) Stop() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.started = false
	return nil
}

func (f *fakePluginRuntime) Reconfigure(_ context.Context, cfg map[string]string, getSecret func(string) (string, bool)) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reconfigN++
	f.lastConfig = cfg
	f.lastSecret, _ = getSecret("solir.plugin.fake.token")
	return nil
}

func (f *fakePluginRuntime) TestConnection(_ context.Context, _ map[string]string, getSecret func(string) (string, bool)) (*clefpb.PluginTestConnectionResponse, error) {
	tok, ok := getSecret("solir.plugin.fake.token")
	if !ok || strings.TrimSpace(tok) == "" {
		return &clefpb.PluginTestConnectionResponse{
			PluginId: f.id,
			Ok:       false,
			State:    clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_AUTH_ERROR,
			Message:  "missing keychain token",
		}, nil
	}
	return &clefpb.PluginTestConnectionResponse{
		PluginId:     f.id,
		Ok:           true,
		State:        clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED,
		AccountLabel: "bot-ok",
		Message:      "connected",
	}, nil
}

func (f *fakePluginRuntime) Status(_ map[string]string, getSecret func(string) (string, bool)) *clefpb.PluginRuntimeStatus {
	f.mu.Lock()
	started := f.started
	f.mu.Unlock()
	tok, ok := getSecret("solir.plugin.fake.token")
	if !started {
		return &clefpb.PluginRuntimeStatus{State: clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED}
	}
	if !ok || tok == "" {
		return &clefpb.PluginRuntimeStatus{State: clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED}
	}
	return &clefpb.PluginRuntimeStatus{
		State:        clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED,
		AccountLabel: "bot-ok",
	}
}

func (f *fakePluginRuntime) Tools() []PluginToolSpec {
	return []PluginToolSpec{
		{
			PluginID: f.id,
			RiskTier: ToolRiskRead,
			Def: piruntime.ToolDef{
				Name:        "fake_ping",
				Label:       "Fake Ping",
				Description: "Returns ping payload",
				Parameters:  map[string]any{"type": "object"},
			},
		},
	}
}

func (f *fakePluginRuntime) InvokeTool(_ context.Context, call PluginToolCall) (piruntime.ToolResult, error) {
	return piruntime.TextToolResult("pong:"+string(call.Input), nil), nil
}

func (f *fakePluginRuntime) HandleAction(_ context.Context, panelID, action, payloadJSON string) (*clefpb.PluginActionResponse, error) {
	return &clefpb.PluginActionResponse{
		PluginId:   f.id,
		Ok:         true,
		Message:    panelID + ":" + action,
		ResultJson: payloadJSON,
	}, nil
}

func signTestPluginBundle(t *testing.T, manifest PluginManifest) SignedBundle {
	t.Helper()
	edSeed := sha256.Sum256([]byte("test-plugin-ed-seed"))
	edPriv := ed25519.NewKeyFromSeed(edSeed[:])
	mlSeed := sha256.Sum256([]byte("test-plugin-ml-seed"))
	mlPub := expandSHA512Blocks("test-plugin-ml|", mlSeed[:], MLDSA87PubKeyBytes)
	bundle, err := SignLocalBundle(edPriv, mlPub, manifest)
	if err != nil {
		t.Fatalf("SignLocalBundle failed: %v", err)
	}
	return bundle
}

func TestRuntimeManagerLifecycleConfigureAndTools(t *testing.T) {
	defer goleak.VerifyNone(t)

	home := t.TempDir()
	reg, err := OpenRegistry(RegistryConfig{SolirHome: home, UserHome: home})
	if err != nil {
		t.Fatalf("OpenRegistry failed: %v", err)
	}

	var secMu sync.RWMutex
	secrets := map[string]string{}
	mgr := NewRuntimeManager(RuntimeManagerConfig{
		Registry: reg,
		GetSecret: func(key string) (string, bool) {
			secMu.RLock()
			defer secMu.RUnlock()
			v, ok := secrets[key]
			return v, ok
		},
	})
	defer func() {
		if err := mgr.Close(); err != nil {
			t.Fatalf("Close failed: %v", err)
		}
	}()

	manifest := PluginManifest{
		ID:           "solir.fake",
		Name:         "Fake Plugin",
		Version:      "1.0.0",
		Capabilities: []string{"workspace_read"},
		ConfigSchema: []PluginConfigFieldSpec{
			{Key: "host", LabelKey: "plugin.host", Kind: "text", DefaultValue: "example.com"},
			{Key: "token", LabelKey: "plugin.token", Kind: "secret", KeychainRef: "solir.plugin.fake.token", Required: true},
		},
	}
	bundle := signTestPluginBundle(t, manifest)
	fp := auth.CanonicalPermissionFingerprint(manifest.Capabilities)

	rt := &fakePluginRuntime{id: manifest.ID}
	mgr.RegisterRuntime(rt)

	if _, err := reg.Install(&clefpb.PluginInstallRequest{
		PluginId:           manifest.ID,
		ManifestJson:       bundle.ManifestJSON,
		Ed25519SigHex:      bundle.Ed25519SigHex,
		MlDsa_87SigHex:     bundle.MLDSA87SigHex,
		Ed25519PubHex:      bundle.Ed25519PubHex,
		MlDsa_87PubHex:     bundle.MLDSA87PubHex,
		ConsentFingerprint: fp,
	}); err != nil {
		t.Fatalf("Install failed: %v", err)
	}
	mgr.OnPluginLifecycleChanged(manifest.ID)

	if mgr.ToolsRevision() == 0 {
		t.Fatal("expected ToolsRevision to increment on install")
	}
	if tools := mgr.ActiveTools(); len(tools) != 1 || tools[0].Def.Name != "fake_ping" {
		t.Fatalf("expected active fake_ping tool, got %+v", tools)
	}

	if _, err := reg.Configure(manifest.ID, map[string]string{"token": "raw-secret"}); err == nil {
		t.Fatal("expected Configure to reject secret kind key")
	}
	if _, err := reg.Configure(manifest.ID, map[string]string{"unknown": "val"}); err == nil {
		t.Fatal("expected Configure to reject unknown key")
	}
	if _, err := reg.Configure(manifest.ID, map[string]string{"host": "custom.local"}); err != nil {
		t.Fatalf("Configure host failed: %v", err)
	}
	mgr.OnPluginLifecycleChanged(manifest.ID)

	testRes, err := mgr.TestConnection(context.Background(), manifest.ID)
	if err != nil || testRes.GetOk() || testRes.GetState() != clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_AUTH_ERROR {
		t.Fatalf("expected AUTH_ERROR before secret set, got ok=%v state=%v err=%v", testRes.GetOk(), testRes.GetState(), err)
	}

	secMu.Lock()
	secrets["solir.plugin.fake.token"] = "tok-xyz"
	secMu.Unlock()
	mgr.OnSecretsUpdated()

	testRes, err = mgr.TestConnection(context.Background(), manifest.ID)
	if err != nil || !testRes.GetOk() || testRes.GetAccountLabel() != "bot-ok" {
		t.Fatalf("expected connected test result, got %+v err=%v", testRes, err)
	}

	entries := mgr.EnrichEntries(reg.List())
	var fakeEntry *clefpb.PluginEntry
	for _, e := range entries {
		if e.GetId() == manifest.ID {
			fakeEntry = e
			break
		}
	}
	if fakeEntry == nil || !fakeEntry.GetRuntimeStatus().GetConfiguredRefs()["solir.plugin.fake.token"] {
		t.Fatalf("expected configured_refs=true in enriched entry, got %+v", fakeEntry)
	}
	if fakeEntry.GetConfigValues()["host"] != "custom.local" {
		t.Fatalf("expected host=custom.local, got %+v", fakeEntry.GetConfigValues())
	}

	res, tier, err := mgr.InvokeTool(context.Background(), PluginToolCall{
		ToolName: "fake_ping",
		Input:    json.RawMessage(`{"q":"1"}`),
	})
	if err != nil || tier != ToolRiskRead || len(res.Content) != 1 || res.Content[0].Text != `pong:{"q":"1"}` {
		t.Fatalf("InvokeTool mismatch: res=%+v tier=%q err=%v", res, tier, err)
	}

	actRes, err := mgr.HandleAction(context.Background(), &clefpb.PluginActionRequest{
		PluginId:    manifest.ID,
		PanelId:     "p1",
		Action:      "sync",
		PayloadJson: `{"ok":true}`,
	})
	if err != nil || !actRes.GetOk() || actRes.GetMessage() != "p1:sync" {
		t.Fatalf("HandleAction mismatch: actRes=%+v err=%v", actRes, err)
	}

	if _, err := reg.Toggle(manifest.ID, false); err != nil {
		t.Fatalf("Toggle off failed: %v", err)
	}
	mgr.OnPluginLifecycleChanged(manifest.ID)
	if tools := mgr.ActiveTools(); len(tools) != 0 {
		t.Fatalf("expected 0 active tools after disable, got %+v", tools)
	}
}
