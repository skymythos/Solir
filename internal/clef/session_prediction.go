package clef

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const predictionLifetime = 10 * time.Minute

type sessionPrediction struct {
	run, project, profile, receiver string
	epoch                           int64
	expires                         time.Time
	timer                           *time.Timer
	predict                         adapters.PromptPrediction
	once                            sync.Once
	cancel                          context.CancelFunc
	text                            string
}

func (g *Gateway) predictionForTurn(ctx context.Context, in *clefpb.SendPromptRequest, entry tools.ToolEntry) adapters.PredictionMode {
	if !in.AllowPrediction || in.WorkspaceMode == "" || strings.EqualFold(in.CollaborationMode, "plan") || turnGoal(ctx).instruction != "" {
		return adapters.PredictionOff
	}
	a, ok := ctx.Value(agentRunKey{}).(agentRun)
	if !ok || a.peer == nil || !localReviewPeer(a.peer.peer) || entry.ID != in.ToolId {
		return adapters.PredictionOff
	}
	if g.adapters.Capabilities(entry.ID).PromptPrediction != adapters.Native {
		return adapters.PredictionOff
	}
	return predictionSupport(entry)
}

func predictionSupport(entry tools.ToolEntry) adapters.PredictionMode {
	switch {
	case entry.ID == "codex" && entry.SupportsRelease("0.167.0", 1):
		return adapters.PredictionInterruptible
	case entry.ID == "codex" && entry.SupportsRelease("0.164.0", 11):
		return adapters.PredictionNative
	case entry.ID == "claude" && entry.SupportsRelease("2.1.280", 0):
		return adapters.PredictionNative
	default:
		return adapters.PredictionOff
	}
}

func (g *Gateway) offerPrediction(in *clefpb.SendPromptRequest, run string, predict adapters.PromptPrediction) {
	s, err := g.activeSession(in.SessionId)
	if err != nil || !g.localThread(s) || g.cfg.Sessions == nil {
		return
	}
	f := g.cfg.Sessions.History(s.Id).Latest
	if f.ID != run || f.Receiver == "" || f.Receiver != g.receiver(in) {
		return
	}
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	a := g.sessionActivity[s.Id]
	if a.runID != run || a.status != sessionlog.RunRunning || a.prediction != nil || g.baseCtx.Err() != nil {
		return
	}
	a.prediction = &sessionPrediction{
		run: run, project: s.ProjectId, profile: s.AgentProfileId, receiver: f.Receiver,
		epoch: s.Epoch, expires: time.Now().Add(predictionLifetime), predict: predict,
	}
	sid, epoch := s.Id, s.Epoch
	a.prediction.timer = time.AfterFunc(predictionLifetime, func() { g.forgetPrediction(sid, run, epoch) })
	g.sessionActivity[sid] = a
}

func (p *sessionPrediction) stop() {
	if p == nil {
		return
	}
	p.timer.Stop()
	if p.cancel != nil {
		p.cancel()
	}
}

func (g *Gateway) stopPredictions() {
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	for sid, a := range g.sessionActivity {
		if a.prediction == nil {
			continue
		}
		a.prediction.stop()
		a.prediction = nil
		g.sessionActivity[sid] = a
	}
}

func (g *Gateway) dropRuntimeSession(sid string) {
	g.forgetPrediction(sid, "", 0)
	if g.adapters != nil {
		g.adapters.DropSession(sid)
	}
}

func (g *Gateway) forgetPrediction(sid, run string, epoch int64) {
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	a := g.sessionActivity[sid]
	if a.prediction == nil || (run != "" && (run != a.prediction.run || epoch != a.prediction.epoch)) {
		return
	}
	a.prediction.stop()
	a.prediction = nil
	g.sessionActivity[sid] = a
}

func (a sessionActivity) predictionMatches(in *clefpb.SessionPredictionRequest) bool {
	p := a.prediction
	return p != nil && p.run == in.RunId && p.epoch == in.ExpectedEpoch && a.status == sessionlog.RunDone && time.Now().Before(p.expires)
}

func (a sessionActivity) predictionCurrent(s *clefpb.Session) bool {
	p := a.prediction
	if s.Epoch != p.epoch || s.ProjectId != p.project || s.AgentProfileId != p.profile || s.PendingApproval {
		return false
	}
	return completedRun(s.LatestRun, p.run) && s.ToolId == a.tool && s.Model == a.model && s.GetGoal().GetStatus() != goalActive
}

func (g *Gateway) currentPrediction(in *clefpb.SessionPredictionRequest) *sessionPrediction {
	g.runStateMu.RLock()
	a := g.sessionActivity[in.SessionId]
	g.runStateMu.RUnlock()
	if !a.predictionMatches(in) {
		return nil
	}
	s, err := g.activeSession(in.SessionId)
	if err != nil || !g.localThread(s) || !a.predictionCurrent(s) {
		return nil
	}
	if g.orch != nil && len(g.orch.ListQueue(s.Id)) > 0 {
		return nil
	}
	if a.prediction.receiver != g.receiver(&clefpb.SendPromptRequest{ToolId: s.ToolId, SessionId: s.Id}) {
		return nil
	}
	return a.prediction
}

func (g *Gateway) readPrediction(ctx context.Context, sid string, p *sessionPrediction) {
	ctx, cancel := promptPredictionBudget.bind(ctx)
	defer cancel()
	g.runStateMu.Lock()
	if g.sessionActivity[sid].prediction != p {
		g.runStateMu.Unlock()
		return
	}
	p.cancel = cancel
	g.runStateMu.Unlock()
	text, err := p.predict(ctx)
	g.runStateMu.Lock()
	p.cancel, p.predict = nil, nil
	g.runStateMu.Unlock()
	if err == nil && ctx.Err() == nil {
		p.text = g.scrubber.ScrubString(text)
	}
}

func (g *Gateway) opSessionPrediction(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if conn == nil || !localReviewPeer(conn.peer) || req.GetIdempotencyKey() != "" {
		return nil, errors.New("predictions require a local, uncached request")
	}
	var in clefpb.SessionPredictionRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	if !isSingleSafeSegment(in.SessionId) || in.RunId == "" || in.ExpectedEpoch < 0 {
		return nil, historyChanged()
	}
	out := &clefpb.SessionPredictionResponse{RunId: in.RunId}
	if in.Cancel {
		g.forgetPrediction(in.SessionId, in.RunId, in.ExpectedEpoch)
		return out, nil
	}
	p := g.currentPrediction(&in)
	if p == nil {
		return out, nil
	}
	p.once.Do(func() { g.readPrediction(ctx, in.SessionId, p) })
	if ctx.Err() == nil && g.currentPrediction(&in) == p {
		out.Text = p.text
		out.ExpiresAtUnixMs = p.expires.UnixMilli()
	}
	return out, nil
}
