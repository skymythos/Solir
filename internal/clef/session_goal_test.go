package clef

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

func goalRequest(t *testing.T, g *Gateway, conn *peerConn, in *clefpb.SessionGoalRequest) (*clefpb.Session, error) {
	t.Helper()
	payload, err := proto.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	result, err := g.opSessionGoal(t.Context(), conn, &clefpb.RpcRequest{Payload: payload})
	if err != nil {
		return nil, err
	}
	return result.(*clefpb.Session), nil
}

func goalInput(t *testing.T, g *Gateway, sid, action string) *clefpb.SessionGoalRequest {
	t.Helper()
	s := requireSessionSnapshot(t, g, sid)
	return &clefpb.SessionGoalRequest{SessionId: sid, Action: action, Objective: "Review formatting", ExpectedEpoch: s.Epoch, ExpectedVersion: s.GoalVersion, BudgetTokens: 100, Target: &clefpb.SendPromptRequest{ToolId: "claude", WorkspaceMode: "discuss"}}
}

func requireGoalSnapshot(t *testing.T, g *Gateway, sid string) *clefpb.SessionGoal {
	t.Helper()
	goal := requireSessionSnapshot(t, g, sid).Goal
	if goal == nil {
		t.Fatalf("missing goal for session %q", sid)
	}
	return goal
}

func TestSessionGoalStopsAtBoundaries(t *testing.T) {
	for _, tc := range []struct {
		name, answer, status string
		usage                int64
		count                int
		err                  error
	}{
		{"achieved", "Reviewed.\n[goal-complete]", "complete", 20, 1, nil},
		{"budget", "Progress.\n[goal-continue]", "budgetLimited", 50, 2, nil},
		{"blocked", "Needs approval.\n[goal-blocked]", "blocked", 20, 1, nil},
		{"stalled", "[goal-continue]", "blocked", 50, 1, nil},
		{"missing meter", "Progress.\n[goal-continue]", "paused", 0, 1, nil},
		{"stopped", "", "paused", 0, 1, context.Canceled},
		{"failure", "", "paused", 0, 1, errors.New("failed")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g, sid := relayThread(t)
			calls := 0
			g.toolExecHook = func(_ context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
				calls++
				if calls > tc.count {
					return parsedCLIOutput{}, errors.New("unexpected retry")
				}
				return parsedCLIOutput{Text: tc.answer, Usage: &clefpb.ContextUsage{TotalTokens: tc.usage, Source: "reported"}}, tc.err
			}
			request := goalInput(t, g, sid, "set")
			if _, err := goalRequest(t, g, nil, request); err == nil {
				t.Fatal("untrusted peer could start a goal")
			}
			if _, err := goalRequest(t, g, recoveryPeer(), request); err != nil {
				t.Fatal(err)
			}
			g.asyncWG.Wait()
			goal := requireGoalSnapshot(t, g, sid)
			if strings.Contains(g.lastSessionOutput(sid), "[goal-") {
				t.Fatal("internal completion signal in the shared output")
			}
			if calls != tc.count || goal.Status != tc.status || goal.TokensUsed != int64(tc.count)*tc.usage {
				t.Fatalf("calls %d: %v", calls, goal)
			}
			if _, err := goalRequest(t, g, recoveryPeer(), request); err == nil {
				t.Fatal("duplicate start")
			}
		})
	}
}

func TestSessionGoalPauseAndRestart(t *testing.T) {
	g, sid := relayThread(t)
	conn := recoveryPeer()
	started, release := make(chan struct{}), make(chan struct{})
	count := 0
	g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		count++
		if count == 1 {
			close(started)
			select {
			case <-release:
			case <-ctx.Done():
				return parsedCLIOutput{}, ctx.Err()
			}
		}
		return parsedCLIOutput{Text: "Reviewed one.\n[goal-continue]", Usage: &clefpb.ContextUsage{TotalTokens: 50}}, nil
	}
	if _, err := goalRequest(t, g, conn, goalInput(t, g, sid, "set")); err != nil {
		t.Fatal(err)
	}
	<-started
	s, err := goalRequest(t, g, conn, goalInput(t, g, sid, "pause"))
	if err != nil || s.Goal.Status != "paused" {
		t.Fatalf("pause: %v %v", s, err)
	}
	close(release)
	g.asyncWG.Wait()
	if count != 1 || requireGoalSnapshot(t, g, sid).TokensUsed != 50 {
		t.Fatal("pause lost usage or continued")
	}
	if _, err := goalRequest(t, g, conn, goalInput(t, g, sid, "resume")); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	s = requireSessionSnapshot(t, g, sid)
	if count != 2 || s.Goal == nil || s.Goal.Status != "budgetLimited" {
		t.Fatal("resume failed")
	}
	s.Goal.Status = "active"
	stopGoal(s, "restart")
	if s.Goal.Status != "paused" || s.Goal.Reason != "restart" {
		t.Fatal("unattended resume")
	}
	if _, err := goalRequest(t, g, conn, goalInput(t, g, sid, "clear")); err != nil || requireSessionSnapshot(t, g, sid).Goal != nil {
		t.Fatalf("clear: %v", err)
	}
}

func TestGoalMessagesPreserveOrdinaryTurns(t *testing.T) {
	plain := goalTurn{}
	raw := "Verified.\n[goal-complete]"
	if plain.visibleText(raw) != raw {
		t.Fatal("changed a plain answer")
	}
	goal := newGoalTurn(&clefpb.SessionGoal{Objective: "Review wording", BudgetTokens: 100})
	req := &clefpb.SendPromptRequest{Prompt: "Review wording"}
	if !strings.Contains(goal.modelRequest(req).Prompt, "[goal-continue]") || req.Prompt != "Review wording" {
		t.Fatal("wrong goal scope")
	}
	if goal.visibleText(raw) != "Verified." {
		t.Fatal("internal marker rendered")
	}
	text := &activeTextStream{}
	var visible strings.Builder
	for _, chunk := range []string{"Verified.\n[", "goal-", "com", "plete]"} {
		visible.WriteString(goal.visibleDelta(text, chunk))
	}
	if visible.String() != "Verified.\n" {
		t.Fatal(visible.String())
	}
	if after := goal.visibleDelta(text, " is a marker"); after != "[goal-complete] is a marker" {
		t.Fatal(after)
	}
}

func TestSessionGoalFollowsUserQueue(t *testing.T) {
	g, sid := relayThread(t)
	conn := recoveryPeer()
	started, release := make(chan struct{}), make(chan struct{})
	var sent []string
	g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if !strings.HasPrefix(in.Prompt, "Pursue the following user goal") {
			sent = append(sent, in.Prompt)
			return parsedCLIOutput{Text: "ok", Usage: &clefpb.ContextUsage{TotalTokens: 400, Source: "reported"}}, nil
		}
		sent = append(sent, "goal")
		if len(sent) == 1 {
			close(started)
			select {
			case <-release:
			case <-ctx.Done():
				return parsedCLIOutput{}, ctx.Err()
			}
		}
		return parsedCLIOutput{Text: "Reviewed.\n[goal-continue]", Usage: &clefpb.ContextUsage{TotalTokens: 50, Source: "reported"}}, nil
	}
	s, err := goalRequest(t, g, conn, goalInput(t, g, sid, "set"))
	if err != nil {
		t.Fatal(err)
	}
	<-started
	queueTestFollowUps(t, g, conn, sid, s.Goal.RunId)
	close(release)
	g.asyncWG.Wait()
	goal := requireGoalSnapshot(t, g, sid)
	if !slices.Equal(sent, []string{"goal", "third", "second", "goal"}) || goal.Status != "budgetLimited" || goal.TokensUsed != 100 || len(g.orch.ListQueue(sid)) != 0 {
		t.Fatalf("sent %v, goal %v", sent, goal)
	}
}

func TestSessionGoalResumeDuringRun(t *testing.T) {
	g, sid := relayThread(t)
	conn := recoveryPeer()
	started, release := make(chan struct{}), make(chan struct{})
	calls := 0
	g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		calls++
		if calls > 1 {
			return parsedCLIOutput{}, errors.New("duplicate")
		}
		close(started)
		select {
		case <-release:
		case <-ctx.Done():
			return parsedCLIOutput{}, ctx.Err()
		}
		return parsedCLIOutput{Text: "Progress.\n[goal-continue]", Usage: &clefpb.ContextUsage{TotalTokens: 100, Source: "reported"}}, nil
	}
	first, err := goalRequest(t, g, conn, goalInput(t, g, sid, "set"))
	if err != nil {
		t.Fatal(err)
	}
	<-started
	for _, action := range []string{"pause", "resume"} {
		s, err := goalRequest(t, g, conn, goalInput(t, g, sid, action))
		if err != nil || s.Goal.RunId != first.Goal.RunId {
			t.Fatalf("%s lost active run: %v %v", action, s, err)
		}
	}
	close(release)
	g.asyncWG.Wait()
	goal := requireGoalSnapshot(t, g, sid)
	if calls != 1 || goal.Status != "budgetLimited" || goal.TokensUsed != 100 {
		t.Fatalf("received %d calls for %v", calls, goal)
	}
}

func TestGoalEditKeepsUsageWithoutAcceptingAnOlderConclusion(t *testing.T) {
	g, sid := relayThread(t)
	conn := recoveryPeer()
	started, release := make(chan struct{}), make(chan struct{})
	var prompts []string
	g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		prompts = append(prompts, in.Prompt)
		if len(prompts) == 1 {
			close(started)
			select {
			case <-release:
			case <-ctx.Done():
				return parsedCLIOutput{}, ctx.Err()
			}
		}
		return parsedCLIOutput{Text: "Verified.\n[goal-complete]", Usage: &clefpb.ContextUsage{TotalTokens: 25, Source: "reported"}}, nil
	}
	if _, err := goalRequest(t, g, conn, goalInput(t, g, sid, "set")); err != nil {
		t.Fatal(err)
	}
	<-started
	edit := goalInput(t, g, sid, "edit")
	edit.Objective = "Check the new wording"
	if _, err := goalRequest(t, g, conn, edit); err != nil {
		t.Fatal(err)
	}
	if _, err := goalRequest(t, g, conn, goalInput(t, g, sid, "resume")); err != nil {
		t.Fatal(err)
	}
	close(release)
	g.asyncWG.Wait()
	goal := requireGoalSnapshot(t, g, sid)
	if len(prompts) != 2 || !strings.Contains(prompts[1], edit.Objective) || goal.Status != "complete" || goal.TokensUsed != 50 || goal.RunId != "" {
		t.Fatalf("old conclusion applied to updated objective: %v %v", goal, prompts)
	}
}

func TestGoalDetectsChangesToRoleAndHistory(t *testing.T) {
	g, sid := relayThread(t)
	peer := recoveryPeer()
	s := requireSessionSnapshot(t, g, sid)
	g.stateMu.Lock()
	g.profiles["writer"] = &clefpb.AgentProfile{Id: "writer", SystemPrompt: "Edit wording"}
	g.stateMu.Unlock()
	s.Goal = &clefpb.SessionGoal{Objective: "Check wording", Status: "active", Epoch: s.Epoch, BudgetTokens: 100}
	input := goalInput(t, g, sid, "set").Target
	input.AgentProfileId = new("writer")
	permit, err := g.permitGoal(peer, s, input)
	if err != nil || !g.goalAuthorized(peer, s, permit) {
		t.Fatalf("initial permit: %v", err)
	}
	g.stateMu.Lock()
	g.profiles["writer"].SystemPrompt = "Changed guidance"
	g.stateMu.Unlock()
	if g.goalAuthorized(peer, s, permit) {
		t.Fatal("stale role permitted")
	}
	if err := g.storeGoal(s, permit); err != nil {
		t.Fatal(err)
	}
	changed := g.applyTruncatedSessionMeta(sid, 0, 0, false)
	if changed == nil || changed.Goal == nil {
		t.Fatalf("rewind lost the goal for session %q", sid)
	}
	if changed.Goal.Status != "paused" || changed.Goal.Reason != "changed" {
		t.Fatalf("active after rewind: %v", changed.Goal)
	}
}
