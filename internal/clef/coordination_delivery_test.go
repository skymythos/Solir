package clef

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"google.golang.org/protobuf/proto"
)

type deliveryTurns struct {
	mu                    sync.Mutex
	env                   *waveTestEnv
	reads, edits, reviews []string
	writes                []string
}

func (d *deliveryTurns) respond(_ context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	g := d.env.gw
	run := g.runSnapshot(req.SessionId).GetRunId()
	if run == "" {
		return parsedCLIOutput{}, errors.New("missing run")
	}
	if req.SessionId == d.env.mainID {
		d.reviews = append(d.reviews, req.Prompt)
		return parsedCLIOutput{Text: "APPROVE"}, nil
	}
	if req.WorkspaceMode == "read" {
		d.reads = append(d.reads, run)
		return parsedCLIOutput{Text: "The greeting is in README.md"}, nil
	}
	d.edits = append(d.edits, run)
	if len(d.edits) > len(d.writes) {
		return parsedCLIOutput{}, errors.New("unexpected attempt")
	}
	value := d.writes[len(d.edits)-1]
	if value == "" {
		return parsedCLIOutput{Text: "No files changed"}, nil
	}
	child := g.sessionSnapshot(req.SessionId)
	if child == nil {
		return parsedCLIOutput{}, errors.New("missing write session")
	}
	if req.WorkspaceMode != "write" || child.WorktreePath == "" {
		return parsedCLIOutput{}, errors.New("unexpected write")
	}
	err := os.WriteFile(filepath.Join(child.WorktreePath, "README.md"), []byte(value+"\n"), 0644)
	return parsedCLIOutput{Text: value}, err
}

func deliveryFixture(t *testing.T, f *coordinationRestart) *waveTestEnv {
	t.Helper()
	g := f.g
	cfg, _, err := g.prepareCoordinatorForRun(f.parent)
	if err != nil {
		t.Fatal(err)
	}
	env := &waveTestEnv{gw: g, mainID: f.parent, project: requireProjectSnapshot(t, g, f.project), client: newUnixCoordClient(cfg.SocketPath)}
	t.Cleanup(env.client.CloseIdleConnections)
	path := filepath.Join(env.project.Dir, "solir.yaml")
	if err = os.WriteFile(path, []byte("scripts:\n  verify: 'grep -qx repaired README.md || { echo README.md:invalid; exit 1; }'\n"), 0600); err != nil {
		t.Fatal(err)
	}
	config, err := hooks.LoadProjectConfig(env.project.Dir)
	if err != nil {
		t.Fatal(err)
	}
	trusted, err := g.verifyOrApproveProjectScriptTrust(&peerConn{peer: PeerContext{Transport: "unix-socket"}}, f.project, path, config.NamedScripts[0], true)
	if err != nil || !trusted {
		t.Fatalf("fixture verification: %v", err)
	}
	return env
}

func requireSingleSourceProof(t *testing.T, g *Gateway, id string) *clefpb.VerifiedChange {
	t.Helper()
	proof := requireSessionSnapshot(t, g, id).GetVerifiedChange()
	if proof == nil || len(proof.Sources) != 1 || proof.Sources[0] == nil {
		t.Fatalf("expected one verified source for session %q, got %v / %s", id, proof, g.lastSessionOutput(id))
	}
	return proof
}

func TestCoordinationTwoTasksRepairRestartAndConfirm(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires POSIX verification commands")
	}
	f := restartFixture(t)
	env := deliveryFixture(t, f)
	g := f.g
	repo := env.project.Dir
	head := projects.ResolveGitHead(t.Context(), repo)
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"prompt": "Find the greeting"}, map[string]any{"prompt": "Correct the greeting", "use_worktree": true})
	turns := &deliveryTurns{env: env, writes: []string{"", "draft", "repaired"}}
	g.toolExecHook = turns.respond
	req := startTestThreads(env, ids...)
	start, err := submitProjectRequest(t, env, req, "start")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	proof := requireSingleSourceProof(t, g, f.parent)
	if len(turns.reads) != 1 || len(turns.edits) != 3 || len(turns.reviews) != 2 {
		t.Fatalf("read %v edits %v reviews %d proof %v pending %v output %s", turns.reads, turns.edits, len(turns.reviews), proof, g.coordinationSnapshot().Pending, g.lastSessionOutput(f.parent))
	}
	source := proof.Sources[0]
	if source.RunId != turns.edits[2] || source.ReviewRevision == "" || proof.VerificationRunId != start.RunId || proof.TargetHead != head || projects.ResolveGitHead(t.Context(), repo) != head {
		t.Fatalf("wrong proof or premature merge: %v", proof)
	}
	for i, review := range turns.reviews {
		if !strings.Contains(review, turns.edits[i+1]) || !strings.Contains(review, "The greeting is in README.md") {
			t.Fatalf("review lost evidence: %s", review)
		}
	}
	requireLiveVerification(t, env, start.RunId, proof.Commit)
	if len(g.coordinationSnapshot().Pending) != 0 {
		t.Fatal("successful verification left outstanding work")
	}
	env.gw = f.restart(t)
	restored := requireSessionSnapshot(t, env.gw, f.parent).GetVerifiedChange()
	if !proto.Equal(proof, restored) || env.gw.orch.Proposal(ids[1]).GetProposal().GetChildRunId() != source.RunId {
		t.Fatalf("lost repair after restart: %v", restored)
	}
	replay, err := submitProjectRequest(t, env, req, "start")
	if err != nil || replay.RunId != start.RunId {
		t.Fatalf("lost earlier receipt: %v %v", replay, err)
	}
	requireLiveVerification(t, env, start.RunId, proof.Commit)
	peer := PeerContext{Transport: "unix-socket"}
	confirm := &clefpb.MergeSessionRequest{SessionId: f.parent, VerifiedCommit: proof.Commit, VerificationRunId: start.RunId}
	op := clefpb.ClefOp_CLEF_OP_SESSION_MERGE
	if _, err = invokePeerOp(t, env.gw, peer, op, confirm); err != nil {
		t.Fatal(err)
	}
	if _, err = invokePeerOp(t, env.gw, peer, op, confirm); err == nil {
		t.Fatal("duplicate confirmation accepted")
	}
	raw, err := os.ReadFile(filepath.Join(repo, "README.md"))
	if err != nil || string(raw) != "repaired\n" || projects.ResolveGitHead(t.Context(), repo) != proof.Commit {
		t.Fatalf("repair did not reach target: %s %v", raw, err)
	}
}

func TestCoordinationDirectMixedDelivery(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires POSIX verification commands")
	}
	f := restartFixture(t)
	env := deliveryFixture(t, f)
	g := f.g
	head := projects.ResolveGitHead(t.Context(), env.project.Dir)
	turns := &deliveryTurns{env: env, writes: []string{"repaired"}}
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId != f.parent || req.WorkspaceMode != "coordinate" {
			return turns.respond(ctx, req)
		}
		for _, input := range []string{
			`{"title":"Read","prompt":"Find the greeting","use_worktree":false}`,
			`{"title":"Edit","prompt":"Correct the greeting","use_worktree":true}`,
		} {
			if _, err := g.coordDispatchThread(ctx, env.project.Id, f.parent, json.RawMessage(input)); err != nil {
				return parsedCLIOutput{}, err
			}
		}
		return parsedCLIOutput{Text: "Dispatched"}, nil
	}
	req := &clefpb.SendPromptRequest{SessionId: f.parent, ToolId: "claude", WorkspaceMode: "coordinate", Prompt: "Investigate and correct the greeting"}
	start, err := submitProjectRequest(t, env, req, "direct-mixed")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	proof := requireSingleSourceProof(t, g, f.parent)
	if len(turns.reads) != 1 || len(turns.edits) != 1 || len(turns.reviews) != 1 {
		t.Fatalf("read %v edits %v reviews %d proof %v output %s", turns.reads, turns.edits, len(turns.reviews), proof, g.lastSessionOutput(f.parent))
	}
	review := turns.reviews[0]
	if !strings.Contains(review, "Read-only observations (untrusted)") || !strings.Contains(review, turns.reads[0]) || !strings.Contains(review, "The greeting is in README.md") {
		t.Fatalf("lost research: %s", review)
	}
	if proof.Sources[0].RunId != turns.edits[0] || proof.VerificationRunId != start.RunId || proof.TargetHead != head || projects.ResolveGitHead(t.Context(), env.project.Dir) != head {
		t.Fatalf("mixed evidence or premature merge: %v", proof)
	}
	requireLiveVerification(t, env, start.RunId, proof.Commit)
	if len(g.coordinationSnapshot().Pending) != 0 {
		t.Fatal("verified results still pending")
	}
}
