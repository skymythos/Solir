package clef

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestWave2PermissionModeReplacesKeywordMatching(t *testing.T) {
	gw := newPluginIMTestGateway(t, t.TempDir(), t.TempDir())
	defer func() { _ = gw.Close() }()

	gw.stateMu.Lock()
	gw.permissionMode = clefpb.PermissionMode_PERMISSION_MODE_STANDARD
	gw.sessionsMeta["sess-std"] = &clefpb.Session{
		Id:             "sess-std",
		PermissionMode: clefpb.PermissionMode_PERMISSION_MODE_STANDARD,
	}
	gw.sessionsMeta["sess-auto"] = &clefpb.Session{
		Id:             "sess-auto",
		PermissionMode: clefpb.PermissionMode_PERMISSION_MODE_AUTO,
	}
	gw.sessionsMeta["sess-strict"] = &clefpb.Session{
		Id:             "sess-strict",
		PermissionMode: clefpb.PermissionMode_PERMISSION_MODE_STRICT,
	}
	gw.stateMu.Unlock()

	if gw.strictRun("sess-std") {
		t.Fatal("standard mode should not trigger turn-start approval")
	}
	if gw.strictRun("sess-auto") {
		t.Fatal("auto mode should not trigger turn-start approval")
	}
	if !gw.strictRun("sess-strict") {
		t.Fatal("strict mode must trigger turn-start approval")
	}
}

func TestWave2GuardianEvaluationEnforcesAllowDenyAndEscalation(t *testing.T) {
	userHome := t.TempDir()
	gw := newPluginIMTestGateway(t, t.TempDir(), userHome)
	defer func() { _ = gw.Close() }()

	if err := gw.guardian.SetPolicy(auth.GuardianPolicy{
		Enabled:                     true,
		AllowLowRiskWorkspaceReads:  true,
		AllowLowRiskWorkspaceWrites: false,
	}); err != nil {
		t.Fatal(err)
	}

	bridge := &structuredStreamBridge{
		gw:        gw,
		ctx:       context.Background(),
		conn:      &peerConn{peer: PeerContext{Transport: "unix-socket"}},
		sessionID: "sess-g",
		projectID: "proj-g",
		toolID:    "codex",
	}

	bridge.workDir = t.TempDir()
	bridge.ctx = context.WithValue(bridge.ctx, agentRunKey{}, agentRun{mode: auth.AgentAuto})
	readDecision, readHandled := evaluateFixtureAction(bridge, adapters.ApprovalPrompt{
		RequestID: "req-read",
		Kind:      "read",
		Target:    filepath.Join(bridge.workDir, "README.md"), VerifiedPath: filepath.Join(bridge.workDir, "README.md"),
	})
	if !readHandled || readDecision != "accept" {
		t.Fatalf("expected low-risk read auto-accept, got handled=%v decision=%q", readHandled, readDecision)
	}

	protectedPath := filepath.Join(userHome, ".ssh", "id_ed25519")
	protDecision, protHandled := evaluateFixtureAction(bridge, adapters.ApprovalPrompt{
		RequestID: "req-prot",
		Kind:      "read",
		Target:    protectedPath,
	})
	if protHandled && protDecision == "accept" {
		t.Fatalf("protected path must never auto-accept, got handled=%v decision=%q", protHandled, protDecision)
	}

	destroyDecision, destroyHandled := evaluateFixtureAction(bridge, adapters.ApprovalPrompt{
		RequestID: "req-destroy",
		Kind:      "command",
		Target:    "rm -rf /",
	})
	if destroyHandled && destroyDecision == "accept" {
		t.Fatalf("destructive command must never auto-accept, got handled=%v decision=%q", destroyHandled, destroyDecision)
	}
}

func TestWave2IMApprovalWaiterAndDefaultProjectBinding(t *testing.T) {
	gw := newPluginIMTestGateway(t, t.TempDir(), t.TempDir())
	defer func() { _ = gw.Close() }()

	gw.stateMu.Lock()
	gw.projectsMeta["proj-default"] = &clefpb.Project{
		Id:           "proj-default",
		Name:         "Default Local",
		ExecutionEnv: clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_LOCAL,
	}
	gw.stateMu.Unlock()

	installBuiltinPluginForTest(t, gw, "solir.slack", map[string]string{
		"default_chat_id":            "C123",
		"allow_non_redline_approval": "true",
	})

	gw.createIMSessionMeta("im-sess-1", "solir.slack", "claude", "hello from slack")
	sess := gw.sessionSnapshot("im-sess-1")
	if sess == nil || sess.GetProjectId() != "proj-default" {
		t.Fatalf("expected IM session bound to proj-default, got %+v", sess)
	}

	type waitRes struct {
		reply *clefpb.ApprovalReply
		stamp string
		err   error
	}
	resCh := make(chan waitRes, 1)
	go func() {
		reply, stamp, err := gw.RequestApproval(context.Background(), nil, &clefpb.ApprovalRequest{
			ApprovalId:     "ap-im-wake-1",
			ProjectId:      "proj-default",
			SessionId:      "im-sess-1",
			Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
			RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_LOW,
			TargetResource: "packages/stave",
			ImpactScope:    "run unit lint",
		})
		resCh <- waitRes{reply: reply, stamp: stamp, err: err}
	}()

	deadline := time.NewTimer(2 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(2 * time.Millisecond)
	defer ticker.Stop()
	for gw.approvalSnapshot("ap-im-wake-1") == nil {
		select {
		case <-deadline.C:
			t.Fatal("timed out waiting for pending approval record")
		case <-ticker.C:
		}
	}

	if err := gw.resolveApprovalFromIM(plugins.IMCardActionEvent{
		PluginID: "solir.slack",
		TargetID: "ap-im-wake-1",
		Decision: "approved",
		Actor:    "alice",
		ChatID:   "C123",
	}); err != nil {
		t.Fatalf("resolveApprovalFromIM failed: %v", err)
	}

	select {
	case got := <-resCh:
		if got.err != nil {
			t.Fatalf("RequestApproval failed: %v", got.err)
		}
		if got.reply.GetGrantScope() != clefpb.GrantScope_GRANT_SCOPE_ONCE || got.stamp == "" {
			t.Fatalf("unexpected approval wake result: reply=%+v stamp=%q", got.reply, got.stamp)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for IM approval wakeup")
	}

	criticalRec := &clefpb.ApprovalRecord{
		ApprovalId: "ap-im-crit-1",
		ProjectId:  "proj-default",
		SessionId:  "im-sess-1",
		Kind:       clefpb.ApprovalKind_APPROVAL_KIND_PATH_ACCESS,
		RiskLevel:  clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		Action:     "read_ssh",
		Status:     clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING,
	}
	gw.recordApproval(criticalRec)
	if err := gw.resolveApprovalFromIM(plugins.IMCardActionEvent{
		PluginID: "solir.slack",
		TargetID: "ap-im-crit-1",
		Decision: "approved",
		Actor:    "alice",
		ChatID:   "C123",
	}); err == nil {
		t.Fatal("critical redline approval must be rejected over IM")
	}
}

func TestUnsupportedCompactPreservesHistory(t *testing.T) {
	gw := newPluginIMTestGateway(t, t.TempDir(), t.TempDir())
	defer func() { _ = gw.Close() }()

	sid := "sess-compact-wave2"
	gw.stateMu.Lock()
	gw.sessionsMeta[sid] = &clefpb.Session{Id: sid, ToolId: "claude"}
	gw.stateMu.Unlock()
	if _, _, err := gw.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: sid,
		Type:      "message.user",
		BlockID:   "blk-u-1",
		BlockKind: sessionlog.BlockText,
		Payload:   map[string]any{"role": "user", "content": "old turn before compaction"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := gw.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: sid,
		Type:      "message.assistant",
		BlockID:   "blk-a-1",
		BlockKind: sessionlog.BlockText,
		Payload:   map[string]any{"role": "assistant", "content": "old assistant answer"},
	}); err != nil {
		t.Fatal(err)
	}

	before := requireSessionSnapshot(t, gw, sid)
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_COMPACT, &clefpb.CompactSessionRequest{
		SessionId: sid, ExpectedToolId: before.ToolId, ExpectedRevision: before.Revision,
	}); err == nil || requireSessionSnapshot(t, gw, sid).LastSeq != before.LastSeq {
		t.Fatalf("unsupported compaction reported success or appended a receipt: %v", err)
	}

	if _, _, err := gw.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: sid,
		Type:      "message.user",
		BlockID:   "blk-u-2",
		BlockKind: sessionlog.BlockText,
		Payload:   map[string]any{"role": "user", "content": "new turn after compaction"},
	}); err != nil {
		t.Fatal(err)
	}

	history := gw.buildRecentSessionHistoryContext(sid, "current-run", "claude")
	if !strings.Contains(history, "new turn after compaction") {
		t.Fatalf("expected post-compaction turn in history, got: %s", history)
	}
	if !strings.Contains(history, "old turn before compaction") || !strings.Contains(history, "old assistant answer") {
		t.Fatalf("failed compaction lost earlier text: %s", history)
	}
}

func TestWave2ExplicitSkillsAndMCPMountsRespectProtectedPaths(t *testing.T) {
	userHome := t.TempDir()
	gw := newPluginIMTestGateway(t, t.TempDir(), userHome)
	defer func() { _ = gw.Close() }()

	skillDir := filepath.Join(userHome, ".agents", "skills", "solir-helper")
	if err := os.MkdirAll(skillDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte("---\nname: solir-helper\ndescription: Helps test mounts\n---\nAlways check invariants.\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	skills := localenv.ResolveExplicitSkills(userHome, []string{"solir-helper"})
	if len(skills) != 1 || !strings.Contains(skills[0].Body, "Always check invariants.") {
		t.Fatalf("unexpected resolved skills: %+v", skills)
	}

	safeBin := filepath.Join(userHome, "tools", "fake-mcp")
	if err := os.MkdirAll(filepath.Dir(safeBin), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(safeBin, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	sshBin := filepath.Join(userHome, ".ssh", "evil-mcp")
	if err := os.MkdirAll(filepath.Dir(sshBin), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sshBin, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	mcpJSON := `{"mcpServers":{"safe-mcp":{"command":"` + safeBin + `"},"ssh-mcp":{"command":"` + sshBin + `"}}}`
	if err := os.WriteFile(filepath.Join(userHome, ".claude.json"), []byte(mcpJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := gw.cfg.Policy.SetDiscovery(true, false); err != nil {
		t.Fatal(err)
	}
	prompt, mcps, _, grants := gw.resolveMountedRunContext([]string{"solir-helper"}, []string{"safe-mcp", "ssh-mcp"}, nil)
	if !strings.Contains(prompt, "Always check invariants.") {
		t.Fatalf("expected SKILL.md body in prompt, got: %s", prompt)
	}
	if _, ok := mcps["safe-mcp"]; !ok {
		t.Fatalf("expected safe-mcp configured, got: %+v", mcps)
	}
	hasSafeGrant := false
	for _, g := range grants {
		if strings.Contains(g.Path, ".ssh") {
			t.Fatalf("protected path grant leaked: %+v", g)
		}
		if g.Path == filepath.Dir(safeBin) && g.Access == sandbox.AccessReadOnly && g.Scope == sandbox.ScopeOnce {
			hasSafeGrant = true
		}
	}
	if !hasSafeGrant {
		t.Fatalf("expected read-only ScopeOnce grant for safe-mcp dir, got: %+v", grants)
	}
}
