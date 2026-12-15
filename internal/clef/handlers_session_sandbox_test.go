package clef

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestBuildToolPromptArgsAgyAddsDeduplicatedDirs(t *testing.T) {
	args := buildToolPromptArgs(
		"agy",
		"inspect image",
		"gemini-4-neon",
		"high",
		[]string{
			"/tmp/uploads/sess-1/a.png",
			"/tmp/uploads/sess-1/b.png",
			"/tmp/uploads/sess-2/c.png",
		},
	)
	want := []string{
		"--output-format", "json",
		"--model", "gemini-4-neon-high",
		"--add-dir", "/tmp/uploads/sess-1",
		"--add-dir", "/tmp/uploads/sess-2",
		"-p", "inspect image",
	}
	if !slices.Equal(args, want) {
		t.Fatalf("buildToolPromptArgs mismatch:\ngot:  %v\nwant: %v", args, want)
	}

	codexArgs := buildToolPromptArgs("codex", "fix race", "o4-mini", "low", nil)
	wantCodex := []string{
		"exec", "--skip-git-repo-check", "--json",
		"--model", "o4-mini",
		"-c", `model_reasoning_effort="low"`,
		"fix race",
	}
	if !slices.Equal(codexArgs, wantCodex) {
		t.Fatalf("codex buildToolPromptArgs mismatch:\ngot:  %v\nwant: %v", codexArgs, wantCodex)
	}

	qwenArgs := buildToolPromptArgs("qwen", "audit diff", "qwen3-coder-plus", "medium", nil)
	wantQwen := []string{
		"--output-format", "json",
		"--model", "qwen3-coder-plus",
		"-p", "audit diff",
	}
	if !slices.Equal(qwenArgs, wantQwen) {
		t.Fatalf("qwen buildToolPromptArgs mismatch:\ngot:  %v\nwant: %v", qwenArgs, wantQwen)
	}
}

func TestAppendAttachmentReadGrantsFiltersProtectedAndSandboxPaths(t *testing.T) {
	userHome := "/Users/alice"
	layoutRoot := "/Users/alice/Library/Application Support/Solir/sandbox"
	base := []sandbox.PathGrant{{Path: "/tmp/workspace", Access: sandbox.AccessReadWrite, Scope: sandbox.ScopeProject}}
	got := appendAttachmentReadGrants(base, []string{
		layoutRoot + "/sessions/s1/artifacts/uploads/1.png",
		userHome + "/.ssh/id_ed25519",
		"/tmp/ext-uploads/a.png",
		"/tmp/ext-uploads/b.png",
	}, layoutRoot, userHome)

	if len(got) != 2 {
		t.Fatalf("expected 2 grants (base + deduplicated external dir), got %+v", got)
	}
	if got[1].Path != "/tmp/ext-uploads" || got[1].Access != sandbox.AccessReadOnly || got[1].Scope != sandbox.ScopeOnce {
		t.Fatalf("unexpected external attachment grant: %+v", got[1])
	}
}

func TestOpSessionUploadAttachmentStoresInsideSandboxSessionDir(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}
	customRoot := filepath.Join(t.TempDir(), "sandbox-root")
	if _, err := policy.MoveRoot(customRoot); err != nil {
		t.Fatalf("MoveRoot: %v", err)
	}
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatalf("sessionlog.Open: %v", err)
	}
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatalf("auth.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Auth:      authMgr,
		Bus:       bus.NewEventBus(16),
		Sessions:  sessions,
		Policy:    policy,
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	payload, err := proto.Marshal(&clefpb.UploadAttachmentRequest{
		SessionId: "sess-attach-1",
		Filename:  "shot.png",
		Content:   []byte("png-bytes"),
	})
	if err != nil {
		t.Fatalf("proto.Marshal: %v", err)
	}
	msg, err := gw.opSessionUploadAttachment(context.Background(), nil, &clefpb.RpcRequest{
		ReqId:   "req-1",
		Op:      clefpb.ClefOp_CLEF_OP_SESSION_UPLOAD_ATTACHMENT,
		Payload: payload,
	})
	if err != nil {
		t.Fatalf("opSessionUploadAttachment: %v", err)
	}
	res := msg.(*clefpb.UploadAttachmentResponse)
	if !strings.HasPrefix(res.GetPath(), "solir://attachments/sess-attach-1/") {
		t.Fatalf("expected canonical solir://attachments URI, got %q", res.GetPath())
	}
	layout, err := policy.Layout()
	if err != nil {
		t.Fatalf("policy.Layout: %v", err)
	}
	resolved, err := gw.resolveValidatedAttachments("sess-attach-1", []string{res.GetPath()}, layout)
	if err != nil {
		t.Fatalf("resolveValidatedAttachments: %v", err)
	}
	wantPrefix := filepath.Join(customRoot, "sessions", "sess-attach-1", "artifacts") + string(filepath.Separator)
	if len(resolved) != 1 || !strings.HasPrefix(resolved[0], wantPrefix) {
		t.Fatalf("expected materialized attachment under %q, got %v", wantPrefix, resolved)
	}
}

type captureExecDriver struct {
	sandbox.Driver
	spec sandbox.ExecSpec
}

func (d *captureExecDriver) Prepare(_ context.Context, spec sandbox.ExecSpec) (*sandbox.PreparedCmd, error) {
	d.spec = spec
	return nil, errors.New("captured prepare spec")
}

func TestRunSandboxedToolPlacesEphemeralConfigInsideSandboxLayoutRoot(t *testing.T) {
	tempDir := t.TempDir()
	solirHome := filepath.Join(tempDir, "solir-home")
	customRoot := filepath.Join(tempDir, "sandbox-root")
	userHome := filepath.Join(tempDir, "user-home")
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}
	if _, err := policy.MoveRoot(customRoot); err != nil {
		t.Fatalf("MoveRoot: %v", err)
	}
	driver := &captureExecDriver{Driver: sandbox.NewDefaultDriver()}
	binPath := filepath.Join(tempDir, "claude")
	if err := os.WriteFile(binPath, []byte("#!/bin/sh\nexit 0\n"), 0o700); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	t.Setenv("SOLIR_CLAUDE_BIN", binPath)
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatalf("auth.Open: %v", err)
	}
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatalf("sessionlog.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Auth:      authMgr,
		Bus:       bus.NewEventBus(16),
		Sessions:  sessions,
		Policy:    policy,
		Driver:    driver,
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	gw.stateMu.Lock()
	gw.projectsMeta["proj-1"] = &clefpb.Project{Id: "proj-1", Name: "LoopForge", Dir: tempDir, CoordinatorTool: "claude"}
	gw.sessionsMeta["sess-main-1"] = &clefpb.Session{
		Id: "sess-main-1", ProjectId: "proj-1", WorktreeMode: "direct", ToolId: "claude",
	}
	gw.stateMu.Unlock()

	if _, err := gw.runSandboxedTool(context.Background(), "sess-main-1", "run-ephemeral-1", "claude", "hello", &clefpb.SendPromptRequest{}); err == nil || !strings.Contains(err.Error(), "captured prepare spec") {
		t.Fatalf("expected captured prepare error, got %v", err)
	}
	ephemeralDir := driver.spec.Env["SOLIR_EPHEMERAL_RUN_DIR"]
	wantDir := filepath.Join(customRoot, "runs", "run-ephemeral-1", "ephemeral")
	if ephemeralDir != wantDir {
		t.Fatalf("expected ephemeral dir inside sandbox root %q, got %q", wantDir, ephemeralDir)
	}
	if _, err := os.Stat(filepath.Join(wantDir, "settings.json")); err != nil {
		t.Fatalf("expected settings.json in %q: %v", wantDir, err)
	}
}

func TestLoadPersistedStateBackfillsLegacyProjectMainSession(t *testing.T) {
	solirHome := t.TempDir()
	metaDir := filepath.Join(solirHome, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	raw, err := json.Marshal(persistedGatewayState{
		Projects: []persistedProjectRecord{
			{ID: "proj-legacy", Name: "LoopForge", Dir: "/tmp/loopforge", Branch: "main", CoordinatorTool: "agy"},
		},
	})
	if err != nil {
		t.Fatalf("json.Marshal: %v", err)
	}
	if err := os.WriteFile(filepath.Join(metaDir, "gateway_state.json"), raw, 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatalf("auth.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  solirHome,
		Auth:      authMgr,
		Bus:       bus.NewEventBus(16),
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	proj := gw.projectSnapshot("proj-legacy")
	if proj == nil || proj.GetMainSessionId() == "" {
		t.Fatalf("expected backfilled MainSessionId, got %+v", proj)
	}
	sess := gw.sessionSnapshot(proj.GetMainSessionId())
	if !isProjectMainChatSession(sess) {
		t.Fatalf("expected backfilled session to satisfy isProjectMainChatSession, got %+v", sess)
	}
}

func TestRunSandboxedToolEnforcesReadOnlyRouterForMainChat(t *testing.T) {
	tempDir := t.TempDir()
	solirHome := filepath.Join(tempDir, "solir-home")
	userHome := filepath.Join(tempDir, "user-home")
	repoDir := filepath.Join(tempDir, "repo")
	if err := os.MkdirAll(repoDir, 0o700); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}
	if _, err := policy.GrantPath(sandbox.PathGrant{
		Path: repoDir, Access: sandbox.AccessReadWrite, Scope: sandbox.ScopeProject, ProjectID: "proj-ro",
	}); err != nil {
		t.Fatalf("GrantPath: %v", err)
	}
	driver := &captureExecDriver{Driver: sandbox.NewDefaultDriver()}
	binPath := filepath.Join(tempDir, "claude")
	if err := os.WriteFile(binPath, []byte("#!/bin/sh\nexit 0\n"), 0o700); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	t.Setenv("SOLIR_CLAUDE_BIN", binPath)
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatalf("auth.Open: %v", err)
	}
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatalf("sessionlog.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Auth:      authMgr,
		Bus:       bus.NewEventBus(16),
		Sessions:  sessions,
		Policy:    policy,
		Driver:    driver,
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	gw.stateMu.Lock()
	gw.projectsMeta["proj-ro"] = &clefpb.Project{
		Id: "proj-ro", Name: "RouterProj", Dir: repoDir, CoordinatorTool: "claude", MainSessionId: "sess-main-ro",
	}
	gw.sessionsMeta["sess-main-ro"] = &clefpb.Session{
		Id: "sess-main-ro", ProjectId: "proj-ro", WorktreeMode: "direct", ToolId: "claude",
	}
	gw.sessionsMeta["sess-child-rw"] = &clefpb.Session{
		Id: "sess-child-rw", ProjectId: "proj-ro", ParentSessionId: "sess-main-ro", WorktreeMode: "direct", ToolId: "claude",
	}
	gw.stateMu.Unlock()

	if _, err := gw.runSandboxedTool(context.Background(), "sess-main-ro", "run-main-ro", "claude", "review arch", &clefpb.SendPromptRequest{ProjectId: "proj-ro"}); err == nil || !strings.Contains(err.Error(), "captured prepare spec") {
		t.Fatalf("expected captured prepare error for main chat, got %v", err)
	}
	if !driver.spec.ReadOnlyWorkDir {
		t.Fatalf("expected ReadOnlyWorkDir=true for main chat")
	}
	for _, g := range driver.spec.Grants {
		if g.Access != sandbox.AccessReadOnly {
			t.Fatalf("expected all grants clamped to AccessReadOnly for main chat, got %+v", g)
		}
	}

	if _, err := gw.runSandboxedTool(context.Background(), "sess-child-rw", "run-child-rw", "claude", "fix bug", &clefpb.SendPromptRequest{ProjectId: "proj-ro"}); err == nil || !strings.Contains(err.Error(), "captured prepare spec") {
		t.Fatalf("expected captured prepare error for child thread, got %v", err)
	}
	if driver.spec.ReadOnlyWorkDir {
		t.Fatalf("expected ReadOnlyWorkDir=false for child thread")
	}
	foundRW := false
	for _, g := range driver.spec.Grants {
		if g.Path == repoDir && g.Access == sandbox.AccessReadWrite {
			foundRW = true
		}
	}
	if !foundRW {
		t.Fatalf("expected child thread to keep AccessReadWrite grant for %q, got %+v", repoDir, driver.spec.Grants)
	}
}

func TestBuildRecentSessionHistoryContextExcludesCurrentRunAndPreservesOrder(t *testing.T) {
	solirHome := t.TempDir()
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatalf("sessionlog.Open: %v", err)
	}
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatalf("auth.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  solirHome,
		Auth:      authMgr,
		Bus:       bus.NewEventBus(16),
		Sessions:  sessions,
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	sid := "sess-history-1"
	for _, item := range []sessionlog.AppendInput{
		{SessionID: sid, CLI: "claude", Type: "chat.prompt", BlockID: "blk-u-r1", BlockKind: sessionlog.BlockText, Payload: map[string]string{"role": "user", "content": "first question"}},
		{SessionID: sid, CLI: "claude", Type: "item.completed", BlockID: "blk-a-r1", BlockKind: sessionlog.BlockText, Payload: map[string]string{"content": "first answer"}},
		{SessionID: sid, CLI: "claude", Type: "chat.prompt", BlockID: "blk-u-r2", BlockKind: sessionlog.BlockText, Payload: map[string]string{"role": "user", "content": "second follow-up"}},
	} {
		if _, _, appendErr := sessions.Append(item); appendErr != nil {
			t.Fatalf("sessions.Append(%s): %v", item.BlockID, appendErr)
		}
	}

	got := gw.buildRecentSessionHistoryContext(sid, "r2")
	if !strings.Contains(got, "User:\nfirst question") || !strings.Contains(got, "Assistant:\nfirst answer") {
		t.Fatalf("expected prior turns in history context, got %q", got)
	}
	if strings.Contains(got, "second follow-up") {
		t.Fatalf("expected current run prompt blk-u-r2 to be excluded, got %q", got)
	}
	if strings.Index(got, "first question") > strings.Index(got, "first answer") {
		t.Fatalf("expected chronological turn order, got %q", got)
	}
}

func TestFormatSandboxedToolErrorUnwrapsClaudeJSONAndAuthHint(t *testing.T) {
	profileHome := "/tmp/solir-profile/home"
	rawAuthErr := []byte(`{"type":"result","is_error":true,"api_error":"no_credential","result":"Not logged in · Please run /login"}`)
	authOut := formatSandboxedToolError("claude", "claude-sonnet-5-5", profileHome, rawAuthErr, errors.New("exit status 1"))
	if strings.Contains(authOut.Text, `"api_error"`) || !strings.Contains(authOut.Text, "Settings -> Safety & Isolation") || !strings.Contains(authOut.Text, profileHome) {
		t.Fatalf("expected actionable claude sandbox auth hint without raw JSON, got %q", authOut.Text)
	}

	rawRateErr := []byte(`{"type":"result","is_error":true,"result":"Rate limit exceeded for model"}`)
	rateOut := formatSandboxedToolError("claude", "claude-sonnet-5-5", profileHome, rawRateErr, errors.New("exit status 1"))
	if rateOut.Text != "Rate limit exceeded for model" {
		t.Fatalf("expected unwrapped claude error result, got %q", rateOut.Text)
	}
}

func TestCheckMaasCredentialReadyFailsFastWhenKeyMissing(t *testing.T) {
	solirHome := t.TempDir()
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatalf("auth.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  solirHome,
		Auth:      authMgr,
		Bus:       bus.NewEventBus(16),
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	gw.stateMu.Lock()
	gw.maasProviders["prov-apigo"] = &maas.MaasProvider{
		ID:      "prov-apigo",
		Name:    "ApiGo",
		BaseURL: "https://api.apigo.ai",
		Enabled: true,
	}
	gw.maasRouting["claude"] = maas.CLIRoutingConfig{
		Mode:       "maas",
		ProviderID: "prov-apigo",
	}
	gw.stateMu.Unlock()

	msg, ok := gw.checkMaasCredentialReady("claude")
	if ok || !strings.Contains(msg, "ApiGo") || !strings.Contains(msg, "Settings -> Models") {
		t.Fatalf("expected missing MaaS credential message, got ok=%v msg=%q", ok, msg)
	}

	gw.ApplyHostSecrets(map[string]string{MaasSecretKey("prov-apigo"): "sk-live-apigo"}, nil)
	msg, ok = gw.checkMaasCredentialReady("claude")
	if !ok || msg != "" {
		t.Fatalf("expected MaaS credential check to pass after ApplyHostSecrets, got ok=%v msg=%q", ok, msg)
	}
}
