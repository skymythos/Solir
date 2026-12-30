package clef

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestAgyLoginRequiresSuccessfulProbe(t *testing.T) {
	g := openTestProjectGateway(t, t.TempDir(), t.TempDir())
	defer func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	}()
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(layout.ProfileHome("default"), ".gemini", "antigravity-cli")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"settings.json", ".solir-auth-ok"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if layout.HasProfileAuth("default", "agy") {
		t.Fatal("settings and cached flags do not establish a login")
	}
	if _, ok := g.checkAgySandboxAuth(t.Context(), "auth", "default", "/usr/bin/false", dir, nil, layout); ok {
		t.Fatal("failed probe accepted stale credentials")
	}
	if err := g.cfg.Tools.SetCustomPath("agy", "/usr/bin/false"); err != nil {
		t.Fatal(err)
	}
	payload, marshalErr := proto.Marshal(&clefpb.CheckAuthRequest{ToolId: "agy"})
	if marshalErr != nil {
		t.Fatal(marshalErr)
	}
	_, probeErr := g.opSandboxCheckAuth(t.Context(), nil, &clefpb.RpcRequest{Payload: payload})
	if probeErr == nil || !strings.Contains(probeErr.Error(), "login") {
		t.Fatalf("invalid probe accepted: %v", probeErr)
	}
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	in := &clefpb.SendPromptRequest{SessionId: sess.GetId(), ToolId: "agy", Prompt: "continue", WorkspaceMode: "discuss", HandoffConfirmed: true, HandoffContext: "reviewed"}
	if _, err := g.sendSessionPrompt(t.Context(), nil, in, "login-failure"); err == nil || !strings.Contains(err.Error(), "login") {
		t.Fatalf("expected a failed login probe, got %v", err)
	}
	current := g.sessionSnapshot(sess.GetId())
	if current.GetToolId() != "codex" || current.GetEventCount() != sess.GetEventCount() {
		t.Fatal("failed login mutated the thread")
	}
}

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

func TestScopeAntigravityWorker(t *testing.T) {
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	fresh := func(dir string) *adapters.TurnRequest {
		return &adapters.TurnRequest{ToolID: "agy", SessionID: "thread", WorkerIsolationKey: dir, Env: map[string]string{"SOLIR_EPHEMERAL_RUN_DIR": dir}, ExecSpecBase: sandbox.ExecSpec{ProfileID: "default", Layout: layout, Grants: threadGrants(dir, nil)}}
	}
	policy := sandbox.PersistedPolicy{PathGrants: []sandbox.PathGrant{{Path: "/project", Scope: sandbox.ScopeProject, Access: sandbox.AccessReadOnly}}}
	scopeAntigravityWorker := func(turn *adapters.TurnRequest, prep *isolation.PreparedRun, mode string, snap sandbox.PersistedPolicy) {
		projection.ScopeAntigravityWorker(turn, prep.SettingsPath, prep.MCPPath, prep.RunDir, mode, snap)
	}
	first, next := fresh("/one"), fresh("/two")
	scopeAntigravityWorker(first, &isolation.PreparedRun{RunDir: "/one"}, "write", policy)
	prep := &isolation.PreparedRun{RunDir: "/two"}
	scopeAntigravityWorker(next, prep, "write", policy)
	if first.WorkerIsolationKey != next.WorkerIsolationKey || len(next.Env) != 0 || len(next.ExecSpecBase.Grants) != 0 {
		t.Fatal("empty run directories must not be exposed to persistent workers")
	}
	other := fresh("/two")
	scopeAntigravityWorker(other, prep, "write", sandbox.PersistedPolicy{})
	if other.WorkerIsolationKey == first.WorkerIsolationKey {
		t.Fatal("policy change reused a worker")
	}
	withUpload := fresh("/two")
	withUpload.Attachments = []string{"/upload/a.png"}
	withUpload.ExecSpecBase.Grants = threadGrants(prep.RunDir, withUpload.Attachments)
	scopeAntigravityWorker(withUpload, prep, "write", policy)
	if withUpload.WorkerIsolationKey != "/two" || len(withUpload.ExecSpecBase.Grants) != 2 {
		t.Fatal("attachment grants must stay per run")
	}
}

func TestCodexTurnPreparationReusesPersistentWorkerAcrossRuns(t *testing.T) {
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()
	setupCodexBinaryAndAuth(t, gw, true)
	projectDir := t.TempDir()
	gw.stateMu.Lock()
	gw.projectsMeta["proj-codex"] = &clefpb.Project{Id: "proj-codex", Name: "Lattice", Dir: projectDir, CoordinatorTool: "codex"}
	gw.sessionsMeta["sess-codex"] = &clefpb.Session{Id: "sess-codex", ProjectId: "proj-codex", WorktreeMode: "direct", ToolId: "codex"}
	gw.stateMu.Unlock()

	sendReq := &clefpb.SendPromptRequest{
		SessionId:     "sess-codex",
		ToolId:        "codex",
		WorkspaceMode: "inspect",
		Prompt:        "inspect services",
	}
	turn1, err := gw.prepareTurnRequest(t.Context(), "run-codex-1", sendReq)
	if err != nil {
		t.Fatalf("prepareTurnRequest run 1: %v", err)
	}
	turn2, err := gw.prepareTurnRequest(t.Context(), "run-codex-2", sendReq)
	if err != nil {
		t.Fatalf("prepareTurnRequest run 2: %v", err)
	}
	if turn1.WorkerIsolationKey == "" || turn1.WorkerIsolationKey != turn2.WorkerIsolationKey {
		t.Fatalf("expected identical WorkerIsolationKey across consecutive Codex runs, got %q vs %q", turn1.WorkerIsolationKey, turn2.WorkerIsolationKey)
	}
	if len(turn1.ExecSpecBase.Grants) != 0 || turn1.Env["SOLIR_EPHEMERAL_RUN_DIR"] != "" || turn1.Env["SOLIR_CODEX_MCP_CONFIG"] != "" {
		t.Fatalf("expected unused ephemeral run dir omitted from persistent Codex worker: grants=%+v env=%+v", turn1.ExecSpecBase.Grants, turn1.Env)
	}

	coordA := coordRunConfig{SocketPath: "/tmp/coord.sock", SessionID: "sess-codex", Token: "tok-a"}
	coordB := coordRunConfig{SocketPath: "/tmp/coord.sock", SessionID: "sess-codex", Token: "tok-b"}
	if computeCodexWorkerIsolationKey("default", coordA, "/tmp/h", nil, nil, 1) == computeCodexWorkerIsolationKey("default", coordB, "/tmp/h", nil, nil, 1) {
		t.Fatal("expected coordinator token rotation to rotate Codex worker isolation key")
	}
	scopeA := codexWorkerHomeScope(map[string]string{"CODEX_HOME": "/tmp/h", "SOLIR_MAAS_API_KEY": "sk-1"})
	scopeB := codexWorkerHomeScope(map[string]string{"CODEX_HOME": "/tmp/h", "SOLIR_MAAS_API_KEY": "sk-2"})
	if scopeA == scopeB {
		t.Fatal("expected MaaS API key rotation to rotate Codex worker home scope")
	}
}

func TestThreadGrantsDoNotExposeSiblingAttachments(t *testing.T) {
	paths := []string{"/run/config", "/uploads/a.png", "/uploads/b.png"}
	got := threadGrants(paths[0], paths[1:])
	if len(got) != len(paths) {
		t.Fatalf("unexpected grants: %v", got)
	}
	for i, item := range got {
		if item.Path != paths[i] || item.Access != sandbox.AccessReadOnly || item.Scope != sandbox.ScopeOnce {
			t.Fatalf("unexpected grant %v", item)
		}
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
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Bus:       bus.NewEventBus(16),
		Sessions:  sessions,
		Policy:    policy,
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	owner, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{})
	if err != nil {
		t.Fatal(err)
	}
	sid := owner.GetId()
	payload, err := proto.Marshal(&clefpb.UploadAttachmentRequest{
		SessionId: sid,
		Filename:  "shot.png",
		Content:   []byte("\xff\xd8\xff\xd9"),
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
	if !strings.HasPrefix(res.GetPath(), "solir://attachments/"+sid+"/") {
		t.Fatalf("expected canonical solir://attachments URI, got %q", res.GetPath())
	}
	layout, err := policy.Layout()
	if err != nil {
		t.Fatalf("policy.Layout: %v", err)
	}
	resolved, err := gw.resolveValidatedAttachments(sid, []string{res.GetPath()}, layout)
	if err != nil {
		t.Fatalf("resolveValidatedAttachments: %v", err)
	}
	wantPrefix := filepath.Join(customRoot, "sessions", sid, "artifacts") + string(filepath.Separator)
	if len(resolved.images) != 1 || resolved.images[0].MIME != "image/jpeg" {
		t.Fatal("expected upload bytes to determine the image type independently of the filename")
	}
	if len(resolved.paths) != 1 || !strings.HasPrefix(resolved.paths[0], wantPrefix) {
		t.Fatalf("expected materialized attachment under %q, got %v", wantPrefix, resolved)
	}
}

func TestReeditedImageUsesVerifiedBytes(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	const id = "sess-checked"
	original := []byte("previously generated")
	digest, uri, err := g.cfg.Sessions.StoreAttachment(id, original)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.attachmentSource(id, uri, len(original)-1); err == nil {
		t.Fatal("exceeded remaining attachment budget")
	}
	file := filepath.Join(g.cfg.SolirHome, "sessions", id, "attachments", digest)
	src, err := g.attachmentSource(id, uri, len(original))
	if err != nil || src.name != digest {
		t.Fatal("invalid image scope", err)
	}
	if err = os.WriteFile(file, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), src.name)
	if err = stageUpload(src.data, dest); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(dest)
	if err != nil || string(got) != string(original) {
		t.Fatalf("verified bytes changed: %q, %v", got, err)
	}
	if _, err = g.attachmentSource(id, uri, len(original)); err == nil {
		t.Fatal("reused altered file")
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
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatalf("sessionlog.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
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

	if _, err := gw.runSandboxedTool(context.Background(), "run-ephemeral-1", &clefpb.SendPromptRequest{SessionId: "sess-main-1", ToolId: "claude", Prompt: "hello"}); err == nil || !strings.Contains(err.Error(), "captured prepare spec") {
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

func TestRestoreDoesNotCreateSessionsOrProfiles(t *testing.T) {
	home := t.TempDir()
	gw, err := NewGateway(GatewayConfig{SolirHome: home, UserHome: home})
	if err != nil {
		t.Fatal(err)
	}
	gw.projectsMeta["project"] = &clefpb.Project{Id: "project", Name: "Project"}
	clear(gw.profiles)
	gw.savePersistedState()
	if err := gw.Close(); err != nil {
		t.Fatal(err)
	}
	restored, err := NewGateway(GatewayConfig{SolirHome: home, UserHome: home})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = restored.Close() }()
	if restored.projectSnapshot("project") == nil || len(restored.sessionsMeta) != 0 || len(restored.profiles) != 0 {
		t.Fatal("restoring existing data must not generate a main session or repopulate removed profiles")
	}
}

func TestUnreadableGatewayStateIsNotOverwritten(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "meta", "gateway_state.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{`{"sessions":[`, `null`, `{"sessions":[{}]}`, `{"projects":[{"id":"p"},{"id":"p"}]}`} {
		if err := os.WriteFile(path, []byte(invalid), 0o600); err != nil {
			t.Fatal(err)
		}
		if gw, err := NewGateway(GatewayConfig{SolirHome: home, UserHome: home}); err == nil {
			defer func() { _ = gw.Close() }()
			t.Fatal("expected corrupt state to reject startup")
		}
		if data, err := os.ReadFile(path); err != nil || string(data) != invalid {
			t.Fatalf("corrupt state changed: %q %v", data, err)
		}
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
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatalf("sessionlog.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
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

	if _, err := gw.runSandboxedTool(context.Background(), "run-main-ro", &clefpb.SendPromptRequest{SessionId: "sess-main-ro", ToolId: "claude", Prompt: "review arch"}); err == nil || !strings.Contains(err.Error(), "captured prepare spec") {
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

	if _, err := gw.runSandboxedTool(context.Background(), "run-child-rw", &clefpb.SendPromptRequest{SessionId: "sess-child-rw", ToolId: "claude", Prompt: "fix bug"}); err == nil || !strings.Contains(err.Error(), "captured prepare spec") {
		t.Fatalf("expected captured prepare error for child thread, got %v", err)
	}
	if !driver.spec.ReadOnlyWorkDir {
		t.Fatal("direct project thread must stay read-only")
	}
	for _, grant := range driver.spec.Grants {
		if grant.Access == sandbox.AccessReadWrite {
			t.Fatalf("unexpected writable grant: %q", grant.Path)
		}
	}
}

func TestBuildRecentSessionHistoryContextExcludesCurrentRunAndPreservesOrder(t *testing.T) {
	solirHome := t.TempDir()
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatalf("sessionlog.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  solirHome,
		Bus:       bus.NewEventBus(16),
		Sessions:  sessions,
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	sid := "sess-history-1"
	for _, item := range []sessionlog.AppendInput{
		{SessionID: sid, CLI: "codex", Type: "chat.prompt", BlockID: "blk-u-r0", BlockKind: sessionlog.BlockText, Payload: map[string]string{"role": "user", "cli": "codex", "content": "unreviewed history"}},
		{SessionID: sid, CLI: "claude", Type: "chat.prompt", BlockID: "blk-u-r1", BlockKind: sessionlog.BlockText, Payload: map[string]string{"role": "user", "content": "first question"}},
		{SessionID: sid, CLI: "claude", Type: "item.completed", BlockID: "blk-a-r1", BlockKind: sessionlog.BlockText, Payload: map[string]string{"content": "first answer"}},
		{SessionID: sid, CLI: "claude", Type: "chat.prompt", BlockID: "blk-u-r2", BlockKind: sessionlog.BlockText, Payload: map[string]string{"role": "user", "content": "second follow-up"}},
	} {
		if _, _, appendErr := sessions.Append(item); appendErr != nil {
			t.Fatalf("sessions.Append(%s): %v", item.BlockID, appendErr)
		}
	}

	got := gw.buildRecentSessionHistoryContext(sid, "r2", "claude")
	if !strings.Contains(got, "User:\nfirst question") || !strings.Contains(got, "Assistant:\nfirst answer") {
		t.Fatalf("expected prior turns in history context, got %q", got)
	}
	if strings.Contains(got, "unreviewed history") {
		t.Fatal("history crossed a runtime boundary")
	}
	if strings.Contains(got, "second follow-up") {
		t.Fatalf("expected current run prompt blk-u-r2 to be excluded, got %q", got)
	}
	if strings.Index(got, "first question") > strings.Index(got, "first answer") {
		t.Fatalf("expected chronological turn order, got %q", got)
	}
}

func TestSendAndUploadRequireActiveSession(t *testing.T) {
	gw, _ := newWave2BGateway(t, nil)
	for _, id := range []string{"", "missing", "../bad"} {
		_, sendErr := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
			SessionId: id, Prompt: "hello",
		})
		_, uploadErr := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_UPLOAD_ATTACHMENT, &clefpb.UploadAttachmentRequest{
			SessionId: id, Filename: "test.txt", Content: []byte("hello"),
		})
		if sendErr == nil || uploadErr == nil || gw.sessionSnapshot(id) != nil {
			t.Fatalf("unknown session %q was accepted or created", id)
		}
	}
	sess, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{
		ToolId: "codex", Model: "test-model", Effort: "high",
	})
	if err != nil {
		t.Fatal(err)
	}
	req := &clefpb.SendPromptRequest{SessionId: sess.GetId(), Prompt: "hello"}
	if _, err := gw.prepareSessionSend(req); err != nil {
		t.Fatal(err)
	}
	if req.ToolId != "codex" || req.Model != "test-model" || req.Effort != "high" {
		t.Fatalf("session defaults were lost: %v", req)
	}
	if req.ProtoReflect().Descriptor().Fields().ByName("project_id") != nil {
		t.Fatal("a prompt must not override its session project")
	}
	_, err = invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED, &clefpb.SetSessionArchivedRequest{SessionId: sess.GetId(), Archived: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := gw.prepareSessionSend(req); err == nil {
		t.Fatal("archived session was accepted")
	}
}

func TestRepeatedPromptReturnsOriginalRunFromSessionLog(t *testing.T) {
	gw, _ := newWave2BGateway(t, nil)
	var runs atomic.Int32
	gw.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		runs.Add(1)
		return parsedCLIOutput{Text: "done"}, nil
	}
	sess, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "claude"})
	if err != nil {
		t.Fatal(err)
	}
	send := func() *clefpb.SendPromptResponse {
		t.Helper()
		out, err := invokeKeyedPeerOp(t, gw, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
			SessionId: sess.GetId(), Prompt: "review",
		}, "send-once")
		if err != nil {
			t.Fatal(err)
		}
		return out.(*clefpb.SendPromptResponse)
	}
	first := send()
	gw.asyncWG.Wait()
	again := send()
	gw.asyncWG.Wait()
	if first.GetRunId() == "" || first.GetRunId() != again.GetRunId() || first.UserEventSeq != again.UserEventSeq || again.GetRun().GetStatus() != "done" || runs.Load() != 1 {
		t.Fatalf("receipts %v and %v, executions %d", first, again, runs.Load())
	}
}

func TestReplayKeysStayWithinTheirSession(t *testing.T) {
	gw, _ := newWave2BGateway(t, nil)
	var runs atomic.Int32
	gw.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		runs.Add(1)
		return parsedCLIOutput{Text: "done"}, nil
	}
	conn := openGatewayStreamForTest(t, gw)
	receipts := make(map[string]bool)
	for _, id := range []string{"one", "two"} {
		sess, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "claude"})
		if err != nil {
			t.Fatal(err)
		}
		response := callKeyedRPC(t, conn, id, "same-key", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{SessionId: sess.GetId(), Prompt: "review"})
		var receipt clefpb.SendPromptResponse
		if err := proto.Unmarshal(response.GetPayload(), &receipt); err != nil || receipt.GetRunId() == "" {
			t.Fatalf("invalid receipt %v %v", response, err)
		}
		gw.asyncWG.Wait()
		retry := callKeyedRPC(t, conn, id+"-retry", "same-key", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{SessionId: sess.GetId(), Prompt: "review"})
		var current clefpb.SendPromptResponse
		if err := proto.Unmarshal(retry.GetPayload(), &current); err != nil || current.RunId != receipt.RunId || current.GetRun().GetStatus() != "done" {
			t.Fatalf("stale cached receipt %v %v", &current, err)
		}
		receipts[receipt.GetRunId()] = true
	}
	gw.asyncWG.Wait()
	if len(receipts) != 2 || runs.Load() != 2 {
		t.Fatalf("requests crossed sessions: %d receipts, %d runs", len(receipts), runs.Load())
	}
}

func TestAttachmentHistoryAndIndependentFork(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	g.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "done"}, nil
	}
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{})
	if err != nil {
		t.Fatal(err)
	}
	sid := sess.GetId()
	digest, uri, err := g.cfg.Sessions.StoreAttachment(sid, []byte("attached"))
	if err != nil {
		t.Fatal(err)
	}
	for _, prompt := range []string{"inspect", "follow up"} {
		if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{SessionId: sid, Prompt: prompt, Attachments: []string{uri}}); err != nil {
			t.Fatal(err)
		}
		g.asyncWG.Wait()
	}
	original := checkAttachmentHistory(t, g, sid, uri)
	fork, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_FORK, &clefpb.ForkSessionRequest{SessionId: sid, UpToSeq: requireSessionSnapshot(t, g, sid).LastSeq})
	if err != nil {
		t.Fatal(err)
	}
	fid := fork.(*clefpb.Session).GetId()
	if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_DELETE, &clefpb.DeleteSessionRequest{SessionId: sid}); err != nil {
		t.Fatal(err)
	}
	copied := checkAttachmentHistory(t, g, fid, "solir://attachments/"+fid+"/"+digest)
	sourceIDs := make(map[string]bool)
	for _, block := range original.GetBlocks() {
		sourceIDs[block.GetId()] = true
	}
	for _, block := range copied.GetBlocks() {
		if sourceIDs[block.GetId()] {
			t.Error("fork reused the source block identifier")
		}
	}
	if b, err := g.cfg.Sessions.ReadAttachment(fid, digest); err != nil || string(b) != "attached" {
		t.Fatalf("fork lost its attachment: %q %v", b, err)
	}
}

func checkAttachmentHistory(t *testing.T, g *Gateway, id, expected string) *clefpb.LoadSessionBlocksResponse {
	t.Helper()
	msg, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{SessionId: id})
	if err != nil {
		t.Fatal(err)
	}
	history := msg.(*clefpb.LoadSessionBlocksResponse)
	var ids []string
	for _, block := range history.GetBlocks() {
		if block.GetRole() != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER {
			continue
		}
		ids = append(ids, block.GetId())
		if !slices.Equal(block.GetMeta().GetAttachments(), []string{expected}) {
			t.Errorf("lost attachments on %q in %s", block.GetContent(), id)
		}
	}
	if len(ids) != 2 {
		t.Fatalf("expected both explicit user events, got %v", ids)
	}
	return history
}

func TestAttachmentOwnerCheckedBeforeRecording(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{})
	if err != nil {
		t.Fatal(err)
	}
	_, uri, err := g.cfg.Sessions.StoreAttachment("other", []byte("isolated"))
	if err != nil {
		t.Fatal(err)
	}
	send := &clefpb.SendPromptRequest{SessionId: sess.GetId(), Prompt: "inspect", Attachments: []string{uri}}
	if _, err := g.prepareSessionSend(send); err == nil {
		t.Error("accepted attachment belonging to another session")
	}
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.resolveValidatedAttachments(sess.GetId(), send.GetAttachments(), layout); err == nil {
		t.Error("staged attachment belonging to another session")
	}
	if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT, &clefpb.SessionQueueUpsertRequest{SessionId: sess.GetId(), Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE, Prompt: "queued", Attachments: []string{uri}}); err == nil {
		t.Fatal("queued attachment belonging to another session")
	}
}

func TestMissingRuntimeStopsTheQueueAndReportsFailure(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	for _, tool := range []string{"absent-runtime", "codex"} {
		sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: tool})
		if err != nil {
			t.Fatal(err)
		}
		sid := sess.GetId()
		if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT, &clefpb.SessionQueueUpsertRequest{SessionId: sid, Prompt: "do not start", Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE}); err != nil {
			t.Fatal(err)
		}
		if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{SessionId: sid, Prompt: "hello"}); err != nil {
			t.Fatal(err)
		}
		g.asyncWG.Wait()
		if g.sessionStatus(sid) != "failed" || len(g.orch.ListQueue(sid)) != 1 {
			t.Fatalf("%s must leave the next request queued on failure", tool)
		}
		events, err := g.cfg.Sessions.Replay(sid, 0)
		if err != nil || len(events) != 2 {
			t.Fatalf("expected two records: %v %v", events, err)
		}
		reply := envelopeToStreamBlock(events[1], tool)
		if !reply.GetMeta().GetIsError() || !strings.Contains(reply.GetContent(), tool) {
			t.Fatalf("missing runtime error for %s: %v", tool, reply)
		}
	}
}

func TestBootstrapUsesLiveLogAndRetrySkipsSubmission(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{})
	if err != nil {
		t.Fatal(err)
	}
	sid := sess.GetId()
	original := &clefpb.SendPromptRequest{SessionId: sid, Prompt: "do not rename"}
	if _, err := g.prepareSessionSend(original); err != nil {
		t.Fatal(err)
	}
	if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, Type: "chat.prompt", IdempotencyKey: "same", BlockID: "blk-u-prior", Run: g.acceptedFact("prior", original)}); err != nil {
		t.Fatal(err)
	}
	receipt, err := g.sendSessionPrompt(t.Context(), nil, &clefpb.SendPromptRequest{SessionId: sid, Prompt: "do not rename"}, "same")
	if err != nil || receipt.GetRunId() != "prior" || receipt.GetUserEventSeq() != 1 {
		t.Fatalf("wrong retry response: %v %v", receipt, err)
	}
	boot, err := g.buildBootstrap()
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range boot.GetSessions() {
		if entry.GetId() != sid {
			continue
		}
		if entry.GetLastSeq() != 1 || entry.GetEventCount() != 1 || entry.GetTitle() != sess.GetTitle() {
			t.Fatalf("wrong state for new window: %v", entry)
		}
		return
	}
	t.Fatal("session was missing from bootstrap")
}

func TestMagpieRoutesOnlySelectedRuntimes(t *testing.T) {
	t.Setenv("SOLIR_MAGPIE_MODEL", "codex/test-model")
	for _, tool := range []string{"claude", "codex"} {
		env := map[string]string{}
		var args []string
		model, err := applyMagpieBinding(tool, "other", env, &args)
		if err != nil || model != "codex/test-model" || model != magpieModel(tool) {
			t.Fatalf("incorrect %s model: %s %v", tool, model, err)
		}
		if tool == "claude" && (env["ANTHROPIC_BASE_URL"] != "http://127.0.0.1:3425" || env["ANTHROPIC_MODEL"] != model) {
			t.Fatal("unexpected Claude provider")
		}
		if tool == "codex" && (!strings.Contains(strings.Join(args, " "), "http://127.0.0.1:3425/v1") || env["SOLIR_MAAS_API_KEY"] != "magpie") {
			t.Fatal("unexpected Codex provider")
		}
	}
	if magpieModel("agy") != "" {
		t.Fatal("third-party client routed through Magpie")
	}
	t.Setenv("SOLIR_MAGPIE_MODEL", "other/model")
	var args []string
	if _, err := applyMagpieBinding("claude", "", map[string]string{}, &args); err == nil {
		t.Fatal("unexpected subscription model")
	}
}

func TestRejectedHandoffKeepsPreviousRuntime(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "claude"})
	if err != nil {
		t.Fatal(err)
	}
	g.toolExecHook = func(_ context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.GetToolId() == "codex" {
			return parsedCLIOutput{}, errors.New("sign-in required")
		}
		return parsedCLIOutput{Text: "ready"}, nil
	}
	req := &clefpb.SendPromptRequest{SessionId: sess.GetId(), ToolId: "claude", Prompt: "first request", WorkspaceMode: "discuss"}
	if _, err := g.sendSessionPrompt(t.Context(), nil, req, "first"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	req.ToolId = "codex"
	req.Prompt = "resume"
	if _, err := g.sendSessionPrompt(t.Context(), nil, req, "second"); err == nil {
		t.Fatal("unconfirmed switch accepted")
	}
	req.HandoffConfirmed = true
	req.HandoffContext = "only the approved context"
	bindTestPreview(t, g, req)
	if _, err := g.sendSessionPrompt(t.Context(), nil, req, "second"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if g.sessionSnapshot(sess.GetId()).GetToolId() != "claude" {
		t.Fatal("failed handoff changed active runtime")
	}
}

func TestQuietAfterTurnEnds(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	closed := &structuredStreamBridge{ctx: t.Context()}
	closed.finish()
	stopped := &structuredStreamBridge{ctx: ctx}
	cancel()
	for _, bridge := range []*structuredStreamBridge{closed, stopped} {
		bridge.handleEvent(adapters.CanonicalEvent{Kind: adapters.EventTextDelta, Text: "late"})
		if bridge.didStreamText() {
			t.Fatal("late event changed the conversation")
		}
	}
}

func TestLateResultCannotCompleteStoppedThread(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "claude"})
	if err != nil {
		t.Fatal(err)
	}
	sid := sess.GetId()
	entered := make(chan struct{})
	g.toolExecHook = func(ctx context.Context, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		close(entered)
		<-ctx.Done()
		return parsedCLIOutput{Text: "late success"}, nil
	}
	req := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", Prompt: "old request", WorkspaceMode: "discuss"}
	if _, err := g.sendSessionPrompt(t.Context(), nil, req, "old"); err != nil {
		t.Fatal(err)
	}
	<-entered
	next := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "codex", Prompt: "new request", WorkspaceMode: "discuss", HandoffConfirmed: true, HandoffContext: "approved"}
	if _, err := g.sendSessionPrompt(t.Context(), nil, next, "new"); err == nil || !strings.Contains(err.Error(), "stop the current") {
		t.Fatalf("overlapping handoff: %v", err)
	}
	g.cfg.Loop.StopSession(sid)
	g.asyncWG.Wait()
	if g.turnInProgress(sid) || g.lastSessionOutput(sid) == "late success" {
		t.Fatal("canceled turn still active or accepted a late success")
	}
}

func bindTestPreview(t *testing.T, g *Gateway, in *clefpb.SendPromptRequest) {
	t.Helper()
	sess, err := g.prepareSessionSend(in)
	if err != nil {
		t.Fatal(err)
	}
	preview, err := g.prepareHandoff(t.Context(), sess, in)
	if err != nil {
		t.Fatal(err)
	}
	in.HandoffRevision = preview.Revision
}

func (g *Gateway) beginSessionRun(sessionID, runID string) func() {
	g.runStateMu.Lock()
	activity := g.sessionActivity[sessionID]
	activity.lastOutput = ""
	activity.runID = runID
	activity.status = "running"
	g.sessionActivity[sessionID] = activity
	g.runStateMu.Unlock()
	return func() {
		g.runStateMu.Lock()
		defer g.runStateMu.Unlock()
		active := g.sessionActivity[sessionID]
		if active.runID != runID {
			return
		}
		active.runID = ""
		g.sessionActivity[sessionID] = active
	}
}
