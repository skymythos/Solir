package orchestration

import (
	"errors"
	"fmt"
	"math"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

const (
	DefaultSuggestions         = 4
	DefaultStarts              = 2
	DefaultConcurrency         = 6
	DefaultWaves               = 5
	DefaultRepairs             = 2
	MaxCoordinationStarts      = 32
	MaxCoordinationThreads     = 32
	MaxCoordinationWaves       = 50
	MaxCoordinationRepairs     = 10
	MaxCoordinationSuggestions = 32
)

type Limits struct {
	Suggestions int `json:"suggestions"`
	Starts      int `json:"starts"`
	Concurrency int `json:"concurrency"`
	Waves       int `json:"waves"`
	Repairs     int `json:"repairs"`
}

type Override struct {
	Revision   uint64                     `json:"revision"`
	Limits     *clefpb.CoordinationLimits `json:"limits"`
	Manual     *bool                      `json:"manual,omitempty"`
	NewThreads *clefpb.ThreadPreference   `json:"newThreads,omitempty"`
}

type ThreadValidator func(*clefpb.ThreadPreference) bool

func (o Override) Validate(project string, allowed ThreadValidator) error {
	if o.Revision == 0 {
		return errors.New("invalid coordination policy revision")
	}
	if o.NewThreads != nil && (project == "" || !allowed(o.NewThreads)) {
		return errors.New("invalid stored thread preference")
	}
	if o.Limits != nil {
		return ValidateOverrides(o.Limits)
	}
	return nil
}

type SettingsChange struct {
	project, expected string
	limits            *clefpb.CoordinationLimits
	manual            *bool
	threads           *clefpb.ThreadPreference
}

func ParseSettingsChange(in *clefpb.CoordinationSettingsRequest, allowed ThreadValidator) (*SettingsChange, error) {
	if in.Manual != nil && in.InheritMode {
		return nil, errors.New("choose one execution mode")
	}
	mode := in.Manual != nil || in.InheritMode
	if in.NewThreads != nil {
		return parseThreadPreference(in, mode, allowed)
	}
	if !mode && in.Overrides == nil {
		return nil, nil
	}
	if mode && in.Overrides != nil {
		return nil, errors.New("change execution mode separately from numeric limits")
	}
	if in.Overrides != nil {
		if err := ValidateOverrides(in.Overrides); err != nil {
			return nil, err
		}
	}
	return &SettingsChange{project: in.ProjectId, expected: in.ExpectedRevision, limits: in.Overrides, manual: in.Manual}, nil
}

func parseThreadPreference(in *clefpb.CoordinationSettingsRequest, mode bool, allowed ThreadValidator) (*SettingsChange, error) {
	if in.ProjectId == "" || mode || in.Overrides != nil || len(in.NewThreads.ProtoReflect().GetUnknown()) != 0 {
		return nil, errors.New("change new thread preferences separately for one project")
	}
	if proto.Size(in.NewThreads) != 0 && !allowed(in.NewThreads) {
		return nil, errors.New("invalid thread model or effort")
	}
	return &SettingsChange{project: in.ProjectId, expected: in.ExpectedRevision, threads: proto.CloneOf(in.NewThreads)}, nil
}

func (c *SettingsChange) Apply(s *Ledger) bool {
	if c.expected != s.Revision(c.project) {
		return false
	}
	policy := s.Policies[c.project]
	policy.Revision++
	switch {
	case c.threads != nil:
		policy.NewThreads = nil
		if c.threads.Model != "" {
			policy.NewThreads = c.threads
		}
	case c.limits != nil:
		policy.Limits = c.limits
	default:
		policy.Manual = c.manual
	}
	s.Policies[c.project] = policy
	return true
}

func Ceiling() Limits {
	return Limits{Suggestions: MaxCoordinationSuggestions, Starts: MaxCoordinationStarts, Concurrency: MaxCoordinationThreads, Waves: MaxCoordinationWaves, Repairs: MaxCoordinationRepairs}
}

func ValidateOverrides(l *clefpb.CoordinationLimits) error {
	if l == nil || len(l.ProtoReflect().GetUnknown()) > 0 {
		return errors.New("invalid coordination limits")
	}
	bounds := Ceiling()
	for _, field := range []struct {
		value    *uint32
		min, max int
	}{
		{l.Suggestions, 1, bounds.Suggestions}, {l.Starts, 1, bounds.Starts}, {l.Concurrency, 1, bounds.Concurrency}, {l.Waves, 1, bounds.Waves}, {l.Repairs, 0, bounds.Repairs},
	} {
		if field.value != nil && (int(*field.value) < field.min || int(*field.value) > field.max) {
			return errors.New("coordination limit outside supported range")
		}
	}
	return nil
}

func Count(n int) uint32 {
	if n < 0 {
		return 0
	}
	if n > math.MaxUint32 {
		return math.MaxUint32
	}
	return uint32(n)
}

func (l Limits) Message() *clefpb.CoordinationLimits {
	return &clefpb.CoordinationLimits{
		Suggestions: new(Count(l.Suggestions)), Starts: new(Count(l.Starts)),
		Concurrency: new(Count(l.Concurrency)), Waves: new(Count(l.Waves)), Repairs: new(Count(l.Repairs)),
	}
}

func (l Limits) With(values *clefpb.CoordinationLimits) Limits {
	if values == nil {
		return l
	}
	if values.Suggestions != nil {
		l.Suggestions = int(*values.Suggestions)
	}
	if values.Starts != nil {
		l.Starts = int(*values.Starts)
	}
	if values.Concurrency != nil {
		l.Concurrency = int(*values.Concurrency)
	}
	if values.Waves != nil {
		l.Waves = int(*values.Waves)
	}
	if values.Repairs != nil {
		l.Repairs = int(*values.Repairs)
	}
	return l
}

func (s *Ledger) Revision(project string) string {
	return fmt.Sprintf("v1-%d-%d-%s", s.Policies[""].Revision, s.Policies[project].Revision, project)
}

func (s *Ledger) inheritedManual(project string) bool {
	global := s.Policies[""].Manual
	return project != "" && global != nil && *global
}

func (s *Ledger) Manual(project string) bool {
	if manual := s.Policies[project].Manual; manual != nil {
		return *manual
	}
	return s.inheritedManual(project)
}

func (s *Ledger) Settings(project, parent string, inherited Limits) *clefpb.CoordinationSettingsResponse {
	policy := s.Policies[project]
	result := &clefpb.CoordinationSettingsResponse{
		ProjectId: project, Revision: s.Revision(project), Overrides: proto.CloneOf(policy.Limits),
		Inherited: inherited.Message(), Effective: inherited.With(policy.Limits).Message(),
		InheritedManual: new(s.inheritedManual(project)),
		NewThreads:      proto.CloneOf(policy.NewThreads),
		Ceiling:         Ceiling().Message(), Active: Count(s.ActiveCount(project)),
		WavesUsed: Count(s.Depths[parent]),
	}
	if policy.Manual != nil {
		result.Manual = new(*policy.Manual)
	}
	for _, q := range s.Pending {
		for _, w := range q {
			if w.ProjectID != project {
				continue
			}
			result.RepairsUsed += Count(w.RepairsUsed)
			if w.Stage == WakeInspection {
				result.Inspections = append(result.Inspections, w.Inspection())
			}
		}
	}
	return result
}

func Defaults(concurrency, waves int) Limits {
	if concurrency <= 0 {
		concurrency = DefaultConcurrency
	}
	if waves <= 0 {
		waves = DefaultWaves
	}
	return Limits{Suggestions: DefaultSuggestions, Starts: DefaultStarts, Concurrency: concurrency, Waves: waves, Repairs: DefaultRepairs}
}

func (l Limits) LegacyApproval() Limits {
	l.Starts = min(l.Starts, DefaultStarts)
	l.Concurrency = min(l.Concurrency, DefaultConcurrency)
	l.Waves = min(l.Waves, DefaultWaves)
	l.Repairs = min(l.Repairs, DefaultRepairs)
	return l
}
