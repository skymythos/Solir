package models

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/maas"
)

type Discovery struct {
	id, base, kind string
	provider       *Provider
	detected       string
	models         []maas.MaasModel
	err            error
}

func (providers Providers) Discovery(id string) (*Discovery, error) {
	p := providers[id]
	if DecisionOnly(p) {
		return nil, ErrDecisionOnly
	}
	if p == nil {
		return nil, nil
	}
	return &Discovery{id: id, base: p.BaseURL, kind: p.GatewayKind, provider: p}, nil
}

func (d *Discovery) Fetch(ctx context.Context, client *http.Client, key string) {
	if client == nil {
		d.err = errors.New("network proxy unavailable")
		return
	}
	d.detected, d.models, d.err = maas.FetchModels(ctx, client, d.base, key, d.kind)
}

func (d *Discovery) Apply(providers Providers, reset bool) {
	p := providers.Chat(d.id)
	if p != d.provider || p == nil || p.BaseURL != d.base || p.GatewayKind != d.kind {
		return
	}
	if d.err != nil {
		p.LastSyncError = d.err.Error()
		return
	}
	now := time.Now().UTC()
	p.DetectedKind = d.detected
	p.Models = d.models
	p.LastSyncedAt = &now
	p.LastSyncError = ""
	p.CLIAssignments = maas.SanitizeAssignments(maas.BuildAutoAssignments(d.detected, d.models, p.CLIAssignments, !reset), d.models)
}
