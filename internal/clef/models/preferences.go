package models

import (
	"errors"
	"maps"
	"math"
	"slices"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas/decision"
)

const (
	Off            = "off"
	Shadow         = "shadow"
	Active         = "active"
	ThreadRouting  = "routing"
	PRReview       = "pr_review"
	ContextRanking = "context"
	Complexity     = "model_selection"
	scenarioLimit  = 4
)

type Rule struct {
	Mode     string `json:"mode"`
	Provider string `json:"provider,omitempty"`
	Model    string `json:"model,omitempty"`
}

type Policy map[string]Rule
type Preferences struct {
	Revision uint32            `json:"revision"`
	Policies map[string]Policy `json:"policies,omitempty"`
}

func (p Preferences) Route(project, scenario string) Rule {
	if r, ok := p.Policies[project][scenario]; ok {
		return r
	}
	return p.Policies[""][scenario]
}

func (p Preferences) With(project string, policy Policy) Preferences {
	p.Revision++
	p.Policies = maps.Clone(p.Policies)
	if p.Policies == nil {
		p.Policies = make(map[string]Policy)
	}
	if len(policy) == 0 {
		delete(p.Policies, project)
		return p
	}
	p.Policies[project] = policy
	return p
}

func checkDecisionRule(scenario string, rule Rule, providers Providers, saving bool) error {
	switch scenario {
	case ThreadRouting, PRReview, ContextRanking, Complexity:
	default:
		return errors.New("unknown decision scenario")
	}
	if rule.Mode == Off && rule.Provider == "" && rule.Model == "" {
		return nil
	}
	if rule.Mode != Shadow && rule.Mode != Active {
		return errors.New("invalid decision mode")
	}
	p := providers[rule.Provider]
	if p == nil || rule.Provider == "" || (saving && !p.Enabled) {
		return errors.New("select an enabled decision provider")
	}
	return decision.ValidateModel(p.BaseURL, rule.Model)
}

func (p Preferences) Validate(providers Providers, validProject func(string) bool) error {
	for scope, policy := range p.Policies {
		if (scope != "" && !validProject(scope)) || len(policy) == 0 {
			return errors.New("invalid decision policy")
		}
		for scenario, rule := range policy {
			if err := checkDecisionRule(scenario, rule, providers, false); err != nil {
				return err
			}
		}
	}
	return nil
}

func (providers Providers) Policy(in *clefpb.MaasDecisionPolicy, key func(string) string) (Policy, error) {
	if in == nil || len(in.Routes) > scenarioLimit {
		return nil, errors.New("invalid decision policy")
	}
	policy := make(Policy)
	for _, r := range in.Routes {
		if r == nil || policy[r.Scenario].Mode != "" {
			return nil, errors.New("duplicate or missing decision route")
		}
		rule := Rule{Mode: r.Mode, Provider: r.ProviderId, Model: r.Model}
		if err := checkDecisionRule(r.Scenario, rule, providers, true); err != nil {
			return nil, err
		}
		if rule.Mode != Off && key(rule.Provider) == "" {
			return nil, errors.New("set the decision provider API key in native secure storage")
		}
		policy[r.Scenario] = rule
	}
	return policy, nil
}

func (p Preferences) WithoutProvider(id string) Preferences {
	var policies map[string]Policy
	for project, policy := range p.Policies {
		var updated Policy
		for scenario, rule := range policy {
			if rule.Provider != id || id == "" {
				continue
			}
			if updated == nil {
				updated = make(Policy, len(policy))
				maps.Copy(updated, policy)
			}
			updated[scenario] = Rule{Mode: Off}
		}
		if updated == nil {
			continue
		}
		if policies == nil {
			policies = make(map[string]Policy, len(p.Policies))
			maps.Copy(policies, p.Policies)
		}
		policies[project] = updated
	}
	if policies == nil {
		return p
	}
	p.Policies = policies
	if p.Revision < math.MaxUint32 {
		p.Revision++
	}
	return p
}

func (p Preferences) Fill(out *clefpb.MaasState) {
	out.DecisionRevision = p.Revision
	for _, scope := range slices.Sorted(maps.Keys(p.Policies)) {
		entry := &clefpb.MaasDecisionPolicy{ProjectId: scope}
		rules := p.Policies[scope]
		for _, scenario := range slices.Sorted(maps.Keys(rules)) {
			r := rules[scenario]
			entry.Routes = append(entry.Routes, &clefpb.MaasDecisionRoute{Scenario: scenario, Mode: r.Mode, ProviderId: r.Provider, Model: r.Model})
		}
		out.DecisionPolicies = append(out.DecisionPolicies, entry)
	}
}
