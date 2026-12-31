package clef

import (
	"context"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
)

type gatewayBudget time.Duration

const (
	approvalNotificationBudget = gatewayBudget(10 * time.Second)
	authCheckBudget            = gatewayBudget(15 * time.Second)
	catalogProbeBudget         = gatewayBudget(2 * time.Second)
	connectorPairBudget        = gatewayBudget(20 * time.Second)
	connectorUnpairBudget      = gatewayBudget(10 * time.Second)
	coordinatorShutdownBudget  = gatewayBudget(2 * time.Second)
	decisionActiveBudget       = gatewayBudget(1500 * time.Millisecond)
	decisionShadowBudget       = gatewayBudget(8 * time.Second)
	directorySaveBudget        = gatewayBudget(15 * time.Second)
	materialPushBudget         = gatewayBudget(30 * time.Second)
	mergedPullSyncBudget       = gatewayBudget(30 * time.Second)
	messageDeliveryBudget      = gatewayBudget(20 * time.Second)
	navigationQueryBudget      = gatewayBudget(18 * time.Second)
	pluginActionBudget         = gatewayBudget(30 * time.Second)
	processListBudget          = gatewayBudget(8 * time.Second)
	projectScriptBudget        = gatewayBudget(120 * time.Second)
	promptPredictionBudget     = gatewayBudget(12 * time.Second)
	pullReviewBudget           = gatewayBudget(25 * time.Second)
	qualityGateBudget          = gatewayBudget(15 * time.Minute)
	remoteCatalogBudget        = gatewayBudget(15 * time.Second)
	remoteFinishBudget         = gatewayBudget(10 * time.Second)
	remoteSendBudget           = gatewayBudget(30 * time.Second)
	reviewMutationBudget       = gatewayBudget(15 * time.Second)
	swiftNavigationBudget      = gatewayBudget(38 * time.Second)
	turnSnapshotBudget         = gatewayBudget(10 * time.Second)
)

func (limit gatewayBudget) bind(parent context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(parent, time.Duration(limit))
}

func navigationBudget(language string) gatewayBudget {
	if language == "swift" {
		return swiftNavigationBudget
	}
	return navigationQueryBudget
}

func approvalContext(ctx context.Context, expiresAt time.Time) (context.Context, context.CancelFunc) {
	return context.WithDeadline(ctx, expiresAt)
}

func decisionContext(ctx context.Context, r models.Request) (context.Context, context.CancelFunc) {
	if r.Mode == models.Shadow {
		return decisionShadowBudget.bind(ctx)
	}
	return decisionActiveBudget.bind(ctx)
}
