package models

import (
	"context"
	"math"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas/decision"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	StatusUnavailable = "unavailable"
	StatusStale       = "stale"
	StatusSaturated   = "saturated"
	StatusInterrupted = "interrupted"
	StatusAbstained   = "abstained"
	StatusWouldReuse  = "would_reuse"
	StatusCoordinator = "coordinator"
	StatusRejected    = "rejected"
	StatusReused      = "reused"
	StatusFailedCheck = "failed_check"
	StatusWouldRepair = "would_repair"
	StatusDiscussion  = "discussion"
	StatusAccepted    = "accepted"
	StatusSuggested   = "suggested"
)

const (
	decisionParallelism  = 4
	decisionHistoryLimit = 96
	MessageLimit         = 2048
	LabelLimit           = 128
	Candidates           = 8
)

func DecisionClient() *http.Client {
	return &http.Client{Transport: &http.Transport{
		DialContext:        sandbox.DialPublicTCP,
		DisableKeepAlives:  true,
		DisableCompression: true,
	}}
}

type Executor struct {
	Client      *http.Client
	BindContext func(context.Context, Request) (context.Context, context.CancelFunc)
	Current     func(Request) bool
	Key         func(string) (string, uint64)
	pending     atomic.Int32
	comparisons sync.Map
	observations
	reviewHistory
}

type Request struct {
	Rule
	Scope, Scenario, endpoint string
	Revision                  uint32
	Credential                uint64
}

func (p Preferences) Request(project, scenario string, providers Providers, version func(string) uint64) Request {
	r := p.Route(project, scenario)
	provider := providers[r.Provider]
	if r.Mode == Off || provider == nil || !provider.Enabled || decision.ValidateModel(provider.BaseURL, r.Model) != nil {
		return Request{}
	}
	credential := version(r.Provider)
	if credential == 0 {
		return Request{}
	}
	return Request{r, project, scenario, provider.BaseURL, p.Revision, credential}
}

func (d *Executor) run(ctx context.Context, r Request, b decision.Batch) (Evidence, decision.Result) {
	start := time.Now()
	ev := Evidence{Request: r, Status: StatusUnavailable, Failed: true}
	if ctx.Err() != nil || !d.Current(r) {
		ev.Status = StatusStale
		return ev, nil
	}
	if d.pending.Add(1) > decisionParallelism {
		d.pending.Add(-1)
		ev.Status = StatusSaturated
		return ev, nil
	}
	defer d.pending.Add(-1)
	ctx, cancel := d.BindContext(ctx, r)
	defer cancel()
	key, version := d.Key(r.Provider)
	if version == 0 || version != r.Credential {
		ev.Status = StatusStale
		return ev, nil
	}
	answer, err := decision.Decide(ctx, d.Client, r.endpoint, r.Model, key, b)
	ev.Latency = decisionMillis(time.Since(start))
	if ctx.Err() != nil {
		ev.Status = StatusInterrupted
		return ev, nil
	}
	if err != nil {
		return ev, nil
	}
	if !d.Current(r) {
		ev.Status = StatusStale
		return ev, nil
	}
	ev.Failed = false
	ev.Status = StatusAbstained
	ev.Abstained = true
	return ev, answer
}

func decisionMillis(elapsed time.Duration) uint32 {
	ms := elapsed.Milliseconds()
	if ms < 0 || ms > math.MaxUint32 {
		return math.MaxUint32
	}
	return uint32(ms)
}

type Evidence struct {
	Request           Request
	Status            string
	Latency           uint32
	Failed, Abstained bool
	compared, match   bool
}

func (e *Evidence) Accept(status string) {
	e.Status = status
	e.Abstained = false
}

type observations struct {
	mu     sync.Mutex
	recent []*clefpb.MaasDecisionStat
}

func (o *observations) Snapshot() []*clefpb.MaasDecisionStat {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := make([]*clefpb.MaasDecisionStat, 0, len(o.recent))
	for _, s := range o.recent {
		out = append(out, proto.CloneOf(s))
	}
	return out
}

func (o *observations) stat(r Request) *clefpb.MaasDecisionStat {
	for i, stat := range o.recent {
		if stat.ProjectId == r.Scope && stat.Scenario == r.Scenario && stat.Mode == r.Mode && stat.ProviderId == r.Provider && stat.Model == r.Model {
			o.recent = append(o.recent[:i], o.recent[i+1:]...)
			return stat
		}
	}
	return &clefpb.MaasDecisionStat{ProjectId: r.Scope, Scenario: r.Scenario, Mode: r.Mode, ProviderId: r.Provider, Model: r.Model}
}

func (o *observations) Record(ev Evidence) {
	o.mu.Lock()
	defer o.mu.Unlock()
	s := o.stat(ev.Request)
	s.Observations++
	s.LastStatus = ev.Status
	s.LastLatencyMs = ev.Latency
	if ev.Failed {
		s.Failed++
	}
	if ev.Abstained {
		s.Abstained++
	}
	if ev.compared {
		s.Compared++
	}
	if ev.compared && ev.match {
		s.Matches++
	}
	if len(o.recent) >= decisionHistoryLimit {
		o.recent = o.recent[1:]
	}
	o.recent = append(o.recent, s)
}

type decisionThreshold struct{ probability, margin, confidence float64 }

func (r Request) threshold() decisionThreshold {
	if r.Scenario == PRReview {
		return decisionThreshold{0.98, 0.85, 0.95}
	}
	if r.Scenario != ThreadRouting {
		return decisionThreshold{0.85, 0.5, 0.8}
	}
	return decisionThreshold{0.95, 0.8, 0.9}
}

func (r Request) Choice(a decision.Answer) string {
	bounds := r.threshold()
	p := a.Probabilities[a.Choice]
	if p < bounds.probability || a.Confidence < bounds.confidence {
		return ""
	}
	for label, q := range a.Probabilities {
		if label != a.Choice && p-q < bounds.margin {
			return ""
		}
	}
	return a.Choice
}
