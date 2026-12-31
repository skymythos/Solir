package clef

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

func TestDecisionGateHasOneQuestionAndAnswer(t *testing.T) {
	store := orchestration.New()
	if _, _, err := store.RegisterGate(gateAnswer("p", "gate", true, "first"), nil); err == nil || len(store.ExportDAGSnapshots()) != 0 {
		t.Fatal("an answer created its own gate")
	}
	question, pending, err := store.RegisterGate(gateQuestion("p", "gate", "Publish", "Publish the release?"), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = store.RegisterGate(gateQuestion("p", "gate", question.Title, "Publish another release?"), nil); err == nil {
		t.Fatal("overwrote an outstanding question")
	}
	if !proto.Equal(pending, store.GetDAG("p")) {
		t.Fatal("invalid question changed the pending revision")
	}
	receipt, final, err := store.RegisterGate(gateAnswer("p", "gate", false, "first"), nil)
	if err != nil || !receipt.GetResolved() || receipt.GetApproved() || final.Revision != pending.Revision+1 {
		t.Fatalf("expected a rejected gate, got %v and %v", receipt, err)
	}
	restarted := orchestration.New()
	restarted.ImportDAGSnapshots(store.ExportDAGSnapshots())
	replayed, snap, err := restarted.RegisterGate(gateAnswer("p", "gate", false, "second"), nil)
	if err != nil || !proto.Equal(receipt, replayed) || !proto.Equal(final, snap) {
		t.Fatalf("duplicate resolution changed the receipt, got %v and %v", replayed, err)
	}
	registered, snap, err := restarted.RegisterGate(gateQuestion("p", "gate", question.Title, question.Prompt), nil)
	if err != nil || !proto.Equal(receipt, registered) || !proto.Equal(final, snap) {
		t.Fatalf("duplicate registration reopened the question, got %v and %v", registered, err)
	}
	if _, _, err = restarted.RegisterGate(gateAnswer("p", "gate", true, "second"), nil); err == nil || !proto.Equal(final, restarted.GetDAG("p")) {
		t.Fatal("second author overrode a denial")
	}
}

func TestDecisionGateRacingAnswers(t *testing.T) {
	s := orchestration.New()
	if _, _, err := s.RegisterGate(gateQuestion("p", "gate", "Release", "Proceed?"), nil); err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	result := make(chan error, 2)
	for _, approve := range []bool{true, false} {
		go func() {
			<-start
			_, _, err := s.RegisterGate(gateAnswer("p", "gate", approve, "window"), nil)
			result <- err
		}()
	}
	close(start)
	one, two := <-result, <-result
	conflict := errors.Is(errors.Join(one, two), orchestration.ErrGateConflict)
	if (one == nil) == (two == nil) || !conflict || s.GetDAG("p").Revision != 2 {
		t.Fatalf("expected one answer and one conflict, got %v and %v", one, two)
	}
}

func TestDecisionGateCommitFailureLeavesTaskBlocked(t *testing.T) {
	home := t.TempDir()
	if err := os.WriteFile(filepath.Join(home, "meta"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	g := &Gateway{cfg: GatewayConfig{SolirHome: home}, orch: orchestration.New()}
	if _, _, err := g.orch.RegisterGate(gateQuestion("p", "gate", "Release", "Proceed?"), nil); err != nil {
		t.Fatal(err)
	}
	task, before, err := g.orch.DispatchTask(&clefpb.DagDispatchRequest{ProjectId: "p", TaskId: "t", GateId: "gate"}, "", "", false)
	if err != nil || !task.GetRefused() {
		t.Fatalf("expected a blocked task, got %v and %v", task, err)
	}
	request, err := proto.Marshal(&clefpb.DagGateResolveRequest{ProjectId: "p", GateId: "gate", Approved: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = g.opOrchestrationGateResolve(t.Context(), nil, &clefpb.RpcRequest{Payload: request}); err == nil || !proto.Equal(before, g.orch.GetDAG("p")) {
		t.Fatal("unsaved approval released a task")
	}
	g.cfg.SolirHome = t.TempDir()
	if _, err = g.opOrchestrationGateResolve(t.Context(), nil, &clefpb.RpcRequest{Payload: request}); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(g.stateMetaPath())
	if err != nil {
		t.Fatal(err)
	}
	var committed persistedGatewayState
	if err := json.Unmarshal(raw, &committed); err != nil {
		t.Fatal(err)
	}
	if len(committed.ProjectDAGs) != 1 || !proto.Equal(committed.ProjectDAGs[0], g.orch.GetDAG("p")) {
		t.Fatal("gate receipt differs from persisted DAG")
	}
	if dag := committed.ProjectDAGs[0]; !dag.Gates[0].Approved || dag.Tasks[0].Status != clefpb.DagTaskStatus_DAG_TASK_STATUS_READY {
		t.Fatal("task readiness was not committed with the approval")
	}
}

func TestDecisionGateIMRequiresUnambiguousProject(t *testing.T) {
	g := &Gateway{orch: orchestration.New()}
	for _, project := range []string{"one", "two"} {
		if _, _, err := g.orch.RegisterGate(gateQuestion(project, "gate", project, "Publish?"), nil); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := g.resolveIMDecisionGateTarget("gate", ""); err == nil {
		t.Fatal("a gate shared by two projects was implicitly selected")
	}
	if _, _, err := g.resolveIMDecisionGateTarget("gate:one:gate", "two"); err == nil {
		t.Fatal("accepted an explicitly conflicting project")
	}
	if pid, id, err := g.resolveIMDecisionGateTarget("gate", "two"); err != nil || pid != "two" || id != "gate" {
		t.Fatalf("wrong project selected: %q %q %v", pid, id, err)
	}
}

func TestDecisionGateIMCannotReplaceLocalAnswer(t *testing.T) {
	g := newPluginIMTestGateway(t, t.TempDir(), t.TempDir())
	defer func() { _ = g.Close() }()
	installBuiltinPluginForTest(t, g, "solir.feishu", map[string]string{"default_chat_id": "oc-1", "allow_non_redline_approval": "true"})
	if _, _, err := g.orch.RegisterGate(gateQuestion("p", "gate", "Publish", "Proceed?"), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := invokePeerOp(t, g, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_RESOLVE, &clefpb.DagGateResolveRequest{ProjectId: "p", GateId: "gate"}); err != nil {
		t.Fatal(err)
	}
	final := g.orch.GetDAG("p")
	action := plugins.IMCardActionEvent{PluginID: "solir.feishu", ChatID: "oc-1", ProjectID: "p", TargetID: "gate:p:gate", Decision: "approved"}
	if err := g.handlePluginIMCardAction(t.Context(), action); err == nil || !proto.Equal(final, g.orch.GetDAG("p")) {
		t.Fatal("IM overrode a local denial")
	}
	action.Decision = "rejected"
	if err := g.handlePluginIMCardAction(t.Context(), action); err != nil || !proto.Equal(final, g.orch.GetDAG("p")) {
		t.Fatal("duplicate IM answer changed the decision")
	}
}
