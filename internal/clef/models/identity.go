package models

import (
	"errors"
	"regexp"
	"sort"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/maas/decision"
)

const DecisionConnector = "decision"

type Provider = maas.MaasProvider
type Providers map[string]*maas.MaasProvider
type Routing map[string]maas.CLIRoutingConfig

var decisionID = regexp.MustCompile("^[A-Za-z0-9_-]+$")

var ErrDecisionOnly = errors.New("decision providers cannot be used for chat or model discovery")

func DecisionOnly(p *maas.MaasProvider) bool {
	return p != nil && (p.ConnectorType == DecisionConnector || strings.HasPrefix(p.ID, "decision-") || decision.Provider(p.BaseURL) == "typesafe")
}

func (providers Providers) Chat(id string) *Provider {
	p := providers[id]
	if DecisionOnly(p) {
		return nil
	}
	return p
}

func decisionProviderID(id, endpoint string) bool {
	origin := decision.Provider(endpoint)
	return origin != "" && strings.HasPrefix(id, "decision-"+origin+"-") && decisionID.MatchString(id)
}

func connectorChanged(old *maas.MaasProvider, endpoint, kind string) bool {
	return old != nil && (old.BaseURL != endpoint || old.ConnectorType != kind)
}

func checkProviderIdentity(id, endpoint, kind string) error {
	if strings.TrimSpace(id) != id {
		return errors.New("invalid provider identity")
	}
	if kind == DecisionConnector || strings.HasPrefix(id, "decision-") {
		if kind != DecisionConnector || !decisionProviderID(id, endpoint) {
			return errors.New("invalid decision connector")
		}
	}
	return nil
}

func CheckDecisionConnector(in *clefpb.UpsertMaasProviderRequest, id string, old *maas.MaasProvider) error {
	endpoint := strings.TrimSpace(in.BaseUrl)
	if err := checkProviderIdentity(id, endpoint, strings.TrimSpace(in.ConnectorType)); err != nil {
		return err
	}
	dedicated := strings.TrimSpace(in.ConnectorType) == DecisionConnector
	if in.AutoSync && (dedicated || decision.Provider(endpoint) == "typesafe") {
		return ErrDecisionOnly
	}
	if (dedicated || DecisionOnly(old)) && connectorChanged(old, endpoint, in.ConnectorType) {
		return errors.New("add another decision service to change its endpoint")
	}
	return nil
}

func DefaultRouting() Routing {
	out := make(Routing, len(maas.TargetCLIs))
	for _, cli := range maas.TargetCLIs {
		out[cli] = maas.CLIRoutingConfig{Mode: "native"}
	}
	return out
}

func (providers Providers) Snapshot() []*Provider {
	out := make([]*Provider, 0, len(providers))
	for _, pr := range providers {
		if pr == nil {
			continue
		}
		cp := *pr
		cp.MaskedAPIKey = ""
		out = append(out, &cp)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (providers Providers) restoreRecords(saved []*Provider) error {
	for _, prov := range saved {
		if prov == nil || prov.ID == "" {
			continue
		}
		if err := checkProviderIdentity(prov.ID, prov.BaseURL, prov.ConnectorType); err != nil {
			return err
		}
		prov.MaskedAPIKey = ""
		providers[prov.ID] = prov
	}
	return nil
}

func (providers Providers) Restore(saved []*Provider, routing, prior Routing) error {
	if len(prior) == 0 {
		return providers.restoreRecords(saved)
	}
	if routing == nil {
		return errors.New("missing provider routing destination")
	}
	if err := providers.restoreRecords(saved); err != nil {
		return err
	}
	for cli, cfg := range prior {
		if DecisionOnly(providers[cfg.ProviderID]) {
			continue
		}
		routing[cli] = cfg
	}
	return nil
}
