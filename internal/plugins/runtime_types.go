package plugins

import (
	"context"
	"encoding/json"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
)

const (
	ToolRiskRead    = "read"
	ToolRiskConfirm = "confirm"
	ToolRiskHigh    = "high"
)

type PluginToolSpec struct {
	PluginID string
	Def      piruntime.ToolDef
	RiskTier string
}

type PluginToolCall struct {
	ProjectID string
	SessionID string
	ToolName  string
	Input     json.RawMessage
}

type PluginRuntime interface {
	ID() string
	Start(ctx context.Context, cfg map[string]string, getSecret func(string) (string, bool)) error
	Stop() error
	Reconfigure(ctx context.Context, cfg map[string]string, getSecret func(string) (string, bool)) error
	TestConnection(ctx context.Context, cfg map[string]string, getSecret func(string) (string, bool)) (*clefpb.PluginTestConnectionResponse, error)
	Status(cfg map[string]string, getSecret func(string) (string, bool)) *clefpb.PluginRuntimeStatus
	Tools() []PluginToolSpec
	InvokeTool(ctx context.Context, call PluginToolCall) (piruntime.ToolResult, error)
	HandleAction(ctx context.Context, panelID, action, payloadJSON string) (*clefpb.PluginActionResponse, error)
}

type IMInboundEvent struct {
	PluginID         string
	ChatID           string
	ThreadID         string
	MessageID        string
	ReplyToMessageID string
	SenderID         string
	Text             string
	Locale           string
}

type IMDeliveryTarget struct {
	ChatID           string
	ThreadID         string
	ReplyToMessageID string
	SessionID        string
}

type IMApprovalNotice struct {
	ApprovalID               string
	ProjectID                string
	SessionID                string
	RunID                    string
	Operation                string
	Summary                  string
	ImpactScope              string
	RiskLevel                string
	DeepLinkURL              string
	Locale                   string
	AllowInteractiveDecision bool
}

type IMCardActionEvent struct {
	PluginID   string
	ChatID     string
	ProjectID  string
	TargetID   string
	Decision   string
	Actor      string
	Comment    string
	EnvelopeID string
	MessageID  string
}

type IMDeliveryRuntime interface {
	DeliverReply(ctx context.Context, target IMDeliveryTarget, text string) (string, error)
	DeliverApprovalNotice(ctx context.Context, target IMDeliveryTarget, approval IMApprovalNotice) (string, error)
}
