package messaging

import (
	"context"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/plugins/dingtalk"
	"github.com/SkyMythos-ai/skybot/internal/plugins/feishulark"
	"github.com/SkyMythos-ai/skybot/internal/plugins/im"
	"github.com/SkyMythos-ai/skybot/internal/plugins/slack"
)

type Callbacks struct {
	Index         *bridgeindex.Store
	Inbound       func(context.Context, plugins.IMInboundEvent) error
	CardAction    func(context.Context, plugins.IMCardActionEvent) error
	RouteBound    func(sessionID, pluginID string)
	StatusChanged func()
}

func Register(manager *plugins.RuntimeManager, hooks Callbacks) {
	for _, region := range []feishulark.RegionSpec{feishulark.RegionFeishu, feishulark.RegionLark} {
		manager.RegisterRuntime(feishulark.NewRuntime(config[feishulark.Client](hooks, region)))
	}
	manager.RegisterRuntime(slack.NewRuntime(config[slack.Client](hooks, struct{}{})))
	manager.RegisterRuntime(dingtalk.NewRuntime(config[dingtalk.Client](hooks, struct{}{})))
}

func config[C, R any](hooks Callbacks, spec R) im.RuntimeConfig[C, R] {
	return im.RuntimeConfig[C, R]{
		Spec: spec, BridgeIndex: hooks.Index, OnInboundEvent: hooks.Inbound, OnIMCardAction: hooks.CardAction,
		OnSessionRouteBound: hooks.RouteBound, OnStatusChanged: hooks.StatusChanged,
	}
}
