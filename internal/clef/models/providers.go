package models

import (
	"cmp"
	"fmt"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
)

func (providers Providers) Upsert(in *clefpb.UpsertMaasProviderRequest) (id string, invalidate bool, err error) {
	rootURL, v1URL, err := maas.NormalizeBaseURL(in.GetBaseUrl())
	if err != nil {
		return "", false, err
	}
	now := time.Now().UTC()
	id = cmp.Or(strings.TrimSpace(in.Id), fmt.Sprintf("maas-%d", now.UnixNano()))
	p := providers[id]
	if err := CheckDecisionConnector(in, id, p); err != nil {
		return "", false, err
	}
	base := strings.TrimSpace(in.BaseUrl)
	invalidate = p != nil && (!in.Enabled || p.BaseURL != base)
	if p == nil {
		p = &Provider{ID: id, CreatedAt: now, CLIAssignments: map[string][]string{}}
	}
	kind := strings.TrimSpace(in.ConnectorType)
	p.Name = cmp.Or(strings.TrimSpace(in.Name), kind, "Custom MaaS")
	p.BaseURL, p.RootURL, p.V1URL = base, rootURL, v1URL
	p.ConnectorType = cmp.Or(kind, "generic")
	p.GatewayKind = cmp.Or(strings.TrimSpace(in.GatewayKind), "auto")
	p.Enabled = in.Enabled || p.CreatedAt.Equal(now)
	p.UpdatedAt = now
	p.MaskedAPIKey = ""
	providers[id] = p
	return id, invalidate, nil
}

func fromEffortListMap(src map[string]*clefpb.EffortList) map[string][]string {
	out := make(map[string][]string, len(src))
	for k, v := range src {
		if v != nil {
			out[k] = append([]string(nil), v.GetLevels()...)
		}
	}
	return out
}

func ApplyAssignments(p *Provider, in *clefpb.UpdateMaasAssignmentsRequest) error {
	if DecisionOnly(p) {
		return ErrDecisionOnly
	}
	p.CLIAssignments = maas.SanitizeAssignments(fromEffortListMap(in.CliAssignments), p.Models)
	if len(in.ModelProtocols) > 0 {
		p.ModelProtocols = in.ModelProtocols
	}
	return nil
}

func (routing Routing) RemoveProvider(id string) {
	for cli, cfg := range routing {
		if cfg.ProviderID == id {
			routing[cli] = maas.CLIRoutingConfig{Mode: "native"}
		}
	}
}

func (routing Routing) Configure(providers Providers, in *clefpb.SetMaasCliRoutingRequest) error {
	cli := strings.ToLower(strings.TrimSpace(in.Cli))
	mode := cmp.Or(strings.TrimSpace(in.Mode), "native")
	id := strings.TrimSpace(in.ProviderId)
	if mode == "maas" && (DecisionOnly(providers[id]) || strings.HasPrefix(id, "decision-")) {
		return ErrDecisionOnly
	}
	routing[cli] = maas.CLIRoutingConfig{Mode: mode, ProviderID: id, DefaultModel: strings.TrimSpace(in.DefaultModel)}
	return nil
}
