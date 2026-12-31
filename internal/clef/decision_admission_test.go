package clef

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"testing/synctest"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestDecisionRecheckBeforeChildReceipt(t *testing.T) {
	env := newWaveTestEnv(t)
	g, parent, project := env.gw, env.mainID, env.project.Id
	decisionTestProvider(t, g, env.clientPipe)
	decisionTestSave(t, env.clientPipe, "policy", decisionTestPolicy(project, models.ThreadRouting, models.Active, 0))
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: project, ParentSessionId: parent, ToolId: "claude", Title: "Tests"})
	if err != nil {
		t.Fatal(err)
	}
	const origin = "origin"
	g.turnModes.Store(parent, "coordinate")
	defer g.turnModes.Delete(parent)
	finish := g.beginSessionRun(parent, origin)
	defer finish()
	peer, _ := approvalDesktop(t)
	a := agentRun{root: parent, run: origin, mode: auth.AgentAsk, peer: &peerConn{peer: peer}}
	ctx := context.WithValue(t.Context(), agentRunKey{}, a)
	assignment := orchestration.Assignment{ThreadID: child.Id, ParentRunID: origin, Prompt: "Continue tests"}
	req := &clefpb.SendPromptRequest{WorkspaceMode: "read", SessionId: child.Id, ToolId: child.ToolId, Prompt: assignment.Prompt}
	choice := decisionSelection{
		request:        g.decisionFor(project, models.ThreadRouting),
		parentRevision: g.proposalRevision(g.sessionSnapshot(parent)),
		ID:             child.Id, Revision: g.proposalRevision(g.sessionSnapshot(child.Id)), Title: child.Title,
	}
	if err := g.recheckDecisionChoice(ctx, child, parent, assignment, choice); err != nil {
		t.Fatal(err)
	}
	a.mode = auth.AgentFull
	if g.recheckDecisionChoice(context.WithValue(ctx, agentRunKey{}, a), child, parent, assignment, choice) == nil {
		t.Fatal("changed authority accepted")
	}
	g.ApplyHostSecrets(map[string]string{MaasSecretKey(continuityProviderID): "replacement"}, nil)
	ctx = context.WithValue(ctx, decisionChoiceKey{}, choice)
	err = g.recordChildDispatch(ctx, child, parent, "blocked", assignment, req)
	if _, held := g.admissions.Load(child.Id); err == nil || held || g.runSnapshot(child.Id).GetRunId() != "" {
		t.Fatalf("revocation did not release admission without a receipt: %v", err)
	}
	choice.request = g.decisionFor(project, models.ThreadRouting)
	if err := g.recheckDecisionChoice(ctx, child, parent, assignment, choice); err != nil {
		t.Fatal(err)
	}
	decisionTestSave(t, env.clientPipe, "disable", decisionTestPolicy(project, models.ThreadRouting, models.Off, 1))
	if g.recheckDecisionChoice(ctx, child, parent, assignment, choice) == nil {
		t.Fatal("disabled rule accepted a previously selected thread")
	}
}

func TestDecisionDeadlineDropsLateSuccess(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		provider := models.Providers{continuityProviderID: {Enabled: true, BaseURL: continuityProviderURL}}
		for _, tc := range []struct {
			mode     string
			duration time.Duration
		}{{models.Active, 1500 * time.Millisecond}, {models.Shadow, 8 * time.Second}} {
			settings := models.Preferences{}.With("", models.Policy{models.ThreadRouting: {Mode: tc.mode, Provider: continuityProviderID, Model: continuityProviderModel}})
			r := settings.Request("docs", models.ThreadRouting, provider, func(string) uint64 { return 1 })
			var j continuityJudge
			e := models.Executor{Client: &http.Client{Transport: decisionTransport(func(req *http.Request) (*http.Response, error) {
				<-req.Context().Done()
				if !errors.Is(req.Context().Err(), context.DeadlineExceeded) {
					t.Error("expected deadline")
				}
				return j.RoundTrip(req)
			})}, Current: func(candidate models.Request) bool { return candidate == r }, Key: func(string) (string, uint64) { return continuityProviderKey, 1 }, BindContext: decisionContext}
			start := time.Now()
			ev, match := e.ChooseThread(t.Context(), r, models.NewThreadInput("p", "r", "s", "Continue docs", []models.ThreadChoice{{ID: "c", Title: "Docs"}}))
			if time.Since(start) != tc.duration || !ev.Failed || ev.Status != models.StatusInterrupted || match.ID != "" || len(j.requests) != 1 {
				t.Fatalf("%s accepted late success or retried: %v %s", tc.mode, ev, time.Since(start))
			}
		}
	})
}
