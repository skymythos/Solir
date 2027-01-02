package clef

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/rejoin"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func newSparseWaveTestEnv(t *testing.T) *waveTestEnv {
	t.Helper()
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	projectDir := filepath.Join(userHome, "lattice-fixture")
	if err := os.MkdirAll(projectDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "README.md"), []byte("root readme\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, ".env"), []byte("TOKEN=hidden\n"), 0644); err != nil {
		t.Fatal(err)
	}
	childRepo := filepath.Join(projectDir, "pole-sidecar")
	initGatewayGitRepo(t, childRepo)
	if err := os.WriteFile(filepath.Join(childRepo, "README.md"), []byte("sidecar module\n"), 0644); err != nil {
		t.Fatal(err)
	}

	gw := openTestProjectGateway(t, solirHome, userHome)
	t.Cleanup(func() {
		if err := gw.Close(); err != nil {
			t.Logf("close gateway: %v", err)
		}
	})

	devPub, devPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	devPubHex := hex.EncodeToString(devPub)

	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		if err := gw.ServeStream(ctx, serverPipe, PeerContext{
			Principal:       auth.Principal{Kind: "local", Name: "Test Mac"},
			DevicePubKeyHex: devPubHex,
			Transport:       "unix-socket",
		}); err != nil && ctx.Err() == nil {
			t.Logf("serve stream ended: %v", err)
		}
	}()
	t.Cleanup(func() {
		cancel()
		if err := clientPipe.Close(); err != nil {
			t.Logf("close client pipe: %v", err)
		}
		if err := serverPipe.Close(); err != nil {
			t.Logf("close server pipe: %v", err)
		}
		<-serveDone
	})

	var proj clefpb.Project
	callGatewayTestRPC(t, clientPipe, "sparse-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "LatticeFixture", Dir: projectDir, CoordinatorTool: "claude",
	}, &proj)
	if proj.GetIsGitRepo() {
		t.Fatal("fixture project must be non-Git")
	}
	mainID := proj.GetMainSessionId()
	coordCfg, _, err := gw.prepareCoordinatorForRun(mainID)
	if err != nil {
		t.Fatalf("prepareCoordinatorForRun: %v", err)
	}
	httpClient := newUnixCoordClient(coordCfg.SocketPath)
	t.Cleanup(httpClient.CloseIdleConnections)

	return &waveTestEnv{
		gw:         gw,
		solirHome:  solirHome,
		userHome:   userHome,
		clientPipe: clientPipe,
		client:     httpClient,
		coordCfg:   coordCfg,
		project:    &proj,
		mainID:     mainID,
		devPriv:    devPriv,
		devPubHex:  devPubHex,
	}
}

func TestSparseNonGitProposalGrantBridgeAndCASMerge(t *testing.T) {
	env := newSparseWaveTestEnv(t)
	g := env.gw
	coordCfg, _, err := g.prepareCoordinatorForRun(env.mainID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(coordCfg.SystemPrompt, "[Workspace layout]") || !strings.Contains(coordCfg.SystemPrompt, "pole-sidecar") {
		t.Fatalf("coordinator prompt missing sparse layout guidance: %s", coordCfg.SystemPrompt)
	}

	ids := suggestTestThreads(t, env, "suggest-sparse", map[string]any{
		"title":        "Write AGENTS.md",
		"prompt":       "Generate AGENTS.md describing top-level modules",
		"cli":          "codex",
		"use_worktree": true,
	})

	var childID string
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId == env.mainID {
			return proposalTestHook(ctx, req)
		}
		childID = req.SessionId
		child := g.sessionSnapshot(childID)
		if child.GetWorktreeMode() != "worktree" || child.GetWorktreePath() == "" {
			t.Fatalf("child missing sparse workspace: %+v", child)
		}
		_, prompt, _, _, _, grants, err := g.turnContext(req)
		if err != nil {
			return parsedCLIOutput{}, err
		}
		if !strings.Contains(prompt, "[Isolated sparse workspace]") || !strings.Contains(prompt, "pole-sidecar") {
			t.Fatalf("worker prompt missing sparse guidance: %s", prompt)
		}
		hasROGrant := slices.ContainsFunc(grants, func(gr sandbox.PathGrant) bool {
			return gr.Path == env.project.GetDir() && gr.Access == sandbox.AccessReadOnly && gr.ProjectID == ""
		})
		if !hasROGrant {
			t.Fatalf("missing read-only reference PathGrant: %+v", grants)
		}
		if err := os.WriteFile(filepath.Join(child.GetWorktreePath(), "AGENTS.md"), []byte("# Module Guide\n"), 0644); err != nil {
			return parsedCLIOutput{}, err
		}
		return proposalTestHook(ctx, req)
	}

	if _, err := submitProjectRequest(t, env, startTestThreads(env, ids...), "start-sparse"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()

	if childID == "" {
		t.Fatal("child thread did not run")
	}
	child := g.sessionSnapshot(childID)
	conn := &peerConn{peer: PeerContext{Principal: auth.Principal{Kind: "local"}, Transport: "unix-socket"}}
	ctx := context.WithValue(t.Context(), agentRunKey{}, agentRun{mode: auth.AgentAuto, peer: conn})
	bridge := newStructuredStreamBridge(g, ctx, conn, childID, env.project.GetId(), "run-scope", "codex", "", "blk-scope")
	bridge.workDir = child.GetWorktreePath()
	bridge.readOnly = false
	bridge.readOnlySourceDir = g.sparseReferenceSourceDir(childID, false)

	nestedPath := filepath.Join(env.project.GetDir(), "pole-sidecar", "README.md")
	if !bridge.assessApproval(adapters.ApprovalPrompt{Kind: "workspace_read", Target: nestedPath}).Allows("workspace_read", nestedPath) {
		t.Fatal("expected read-only access to nested child repo README")
	}
	envPath := filepath.Join(env.project.GetDir(), ".env")
	if bridge.assessApproval(adapters.ApprovalPrompt{Kind: "workspace_read", Target: envPath}).Allows("workspace_read", envPath) {
		t.Fatal("allowed reading protected .env from reference dir")
	}
	origAgents := filepath.Join(env.project.GetDir(), "AGENTS.md")
	if bridge.assessApproval(adapters.ApprovalPrompt{Kind: "workspace_write", Target: origAgents, VerifiedPath: origAgents}).Allows("workspace_write", origAgents) {
		t.Fatal("allowed direct write to original project directory")
	}

	parent := requireSessionSnapshot(t, g, env.mainID)
	vc := parent.GetVerifiedChange()
	if vc == nil || !strings.HasPrefix(vc.GetBranch(), sparseVerifiedBranchPrefix) || !slices.Equal(vc.GetFiles(), []string{"AGENTS.md"}) {
		t.Fatalf("expected sparse VerifiedChange on coordinator, got %+v", vc)
	}
	childVC := requireSessionSnapshot(t, g, childID).GetVerifiedChange()
	if childVC == nil || childVC.GetCommit() != vc.GetCommit() {
		t.Fatalf("expected matching sparse VerifiedChange on child, got %+v", childVC)
	}

	mergeReq := &clefpb.MergeSessionRequest{SessionId: env.mainID, VerifiedCommit: vc.GetCommit()}
	op := clefpb.ClefOp_CLEF_OP_SESSION_MERGE
	if tier, ok := rejoin.RequiredTrust(op); !ok || tier != rejoin.TrustLocalHostOnly {
		t.Fatal("sparse merge exposed to remote peer")
	}
	pairedConn := &peerConn{peer: PeerContext{Principal: auth.Principal{Kind: "paired_device"}, Transport: "relay"}}
	if _, err := g.opSessionMerge(t.Context(), pairedConn, &clefpb.RpcRequest{Op: clefpb.ClefOp_CLEF_OP_SESSION_MERGE}); err == nil {
		t.Fatal("paired device allowed to run sparse merge")
	}
	var mergeResp clefpb.MergeSessionResponse
	callGatewayTestRPC(t, env.clientPipe, "merge-sparse", clefpb.ClefOp_CLEF_OP_SESSION_MERGE, mergeReq, &mergeResp)
	if !mergeResp.GetMerged() {
		t.Fatal("expected sparse merge to succeed")
	}
	data, err := os.ReadFile(filepath.Join(env.project.GetDir(), "AGENTS.md"))
	if err != nil || string(data) != "# Module Guide\n" {
		t.Fatalf("AGENTS.md not applied: data=%q err=%v", string(data), err)
	}
	if _, err := os.Lstat(filepath.Join(env.project.GetDir(), ".git")); !os.IsNotExist(err) {
		t.Fatal("must not create .git inside user directory")
	}
	if requireSessionSnapshot(t, g, env.mainID).GetVerifiedChange() != nil {
		t.Fatal("verified change was not cleared after merge")
	}
	if r := callPipeRPC(t, env.clientPipe, "replay-sparse", clefpb.ClefOp_CLEF_OP_SESSION_MERGE, mergeReq); r.GetOk() {
		t.Fatal("replayed sparse merge")
	}
}
