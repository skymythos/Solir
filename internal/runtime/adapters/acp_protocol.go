package adapters

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

const (
	acpUpdateAgentMessageChunk      = "agent_message_chunk"
	acpUpdateAgentThoughtChunk      = "agent_thought_chunk"
	acpUpdateToolCall               = "tool_call"
	acpUpdateToolCallUpdate         = "tool_call_update"
	acpUpdatePlan                   = "plan"
	acpUpdateUsageUpdate            = "usage_update"
	acpMethodSessionSetConfigOption = "session/set_config_option"
	acpMethodSessionCancel          = "session/cancel"
	acpMethodSessionClose           = "session/close"
	acpMethodInitialize             = "initialize"
	acpMethodSessionPrompt          = "session/prompt"
	acpSetOptionPrefix              = "session/set_"
)

const (
	acpMethodSolirCapabilities        = "solir/capabilities"
	acpMethodSessionUpdate            = "session/update"
	acpMethodSessionRequestPermission = "session/request_permission"
	acpMethodElicitationCreate        = "elicitation/create"
	acpMethodSessionResume            = "session/resume"
	acpMethodSessionLoad              = "session/load"
	acpMethodSessionNew               = "session/new"
)

type acpInitParams struct {
	ProtocolVersion    int               `json:"protocolVersion"`
	ClientCapabilities acpClientCaps     `json:"clientCapabilities"`
	ClientInfo         acpClientInfoSpec `json:"clientInfo"`
}

type acpElicitationCapabilities struct {
	Form struct{} `json:"form"`
}

type acpClientCaps struct {
	Elicitation acpElicitationCapabilities `json:"elicitation"`
	FS          acpFSCaps                  `json:"fs"`
	Terminal    bool                       `json:"terminal"`
}

type acpFSCaps struct {
	ReadTextFile  bool `json:"readTextFile"`
	WriteTextFile bool `json:"writeTextFile"`
}

type acpClientInfoSpec struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type acpServerCaps struct {
	restoreMethod                   string
	supportsAntigravitySystemPrompt bool
	supportsCloseSession            bool
	supportsImagePrompt             bool
}

type acpInitResult struct {
	ProtocolVersion   int `json:"protocolVersion"`
	AgentCapabilities struct {
		LoadSession        bool `json:"loadSession"`
		PromptCapabilities struct {
			Image bool `json:"image"`
		} `json:"promptCapabilities"`
		SessionCapabilities struct {
			Resume *struct{} `json:"resume"`
			Close  *struct{} `json:"close"`
		} `json:"sessionCapabilities"`
		Meta struct {
			Antigravity struct {
				SystemPrompt struct {
					Append bool `json:"append"`
				} `json:"systemPrompt"`
			} `json:"antigravity"`
		} `json:"_meta"`
	} `json:"agentCapabilities"`
}

type acpSessionNewParams struct {
	SessionID  string              `json:"sessionId,omitempty"`
	Cwd        string              `json:"cwd,omitempty"`
	MCPServers []mcpwire.ACPServer `json:"mcpServers"`
	Model      string              `json:"model,omitempty"`
	Meta       map[string]any      `json:"_meta,omitempty"`
}

type acpConfigOptionValue struct {
	wireValue string
	Options   []acpConfigOptionValue `json:"options"`
	Value     string                 `json:"value"`
	Name      string                 `json:"name"`
}

type acpConfigOption struct {
	Category     string                 `json:"category"`
	ID           string                 `json:"id"`
	CurrentValue string                 `json:"currentValue"`
	Options      []acpConfigOptionValue `json:"options"`
}

func (o *acpConfigOption) UnmarshalJSON(raw []byte) error {
	var head struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return err
	}
	if head.Type != "" && head.Type != "select" {
		return nil
	}
	type option acpConfigOption
	return json.Unmarshal(raw, (*option)(o))
}

type acpModeItem struct {
	ID string `json:"id"`
}

type acpSessionNewResult struct {
	SessionID string `json:"sessionId"`
	Models    *struct {
		AvailableModels []struct {
			ModelID string `json:"modelId"`
		} `json:"availableModels"`
		CurrentModelID string `json:"currentModelId"`
	} `json:"models"`
	Modes *struct {
		CurrentModeID  string        `json:"currentModeId"`
		AvailableModes []acpModeItem `json:"availableModes"`
	} `json:"modes"`
	ConfigOptions []acpConfigOption `json:"configOptions"`
}

type acpSessionMeta struct {
	toolID            string
	dshProvider       string
	generation        int64
	legacyModels      []acpConfigOptionValue
	legacyModes       []string
	legacyMode        string
	legacyModel       string
	hasModels         bool
	account           string
	prompted          bool
	acpSessionID      string
	availableModes    []string
	configOptionsByID map[string]acpConfigOption
	currentModel      string
	currentEffort     string
	currentMode       string
}

type acpPromptPart struct {
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
}

type acpSessionPromptParams struct {
	SessionID string          `json:"sessionId"`
	Prompt    []acpPromptPart `json:"prompt"`
}

type acpSessionCancelParams struct {
	SessionID string `json:"sessionId"`
}

type acpSessionHeader struct {
	SessionID string `json:"sessionId"`
}

type acpSessionUpdateParams struct {
	SessionID string            `json:"sessionId"`
	Update    *acpSessionUpdate `json:"update"`
}

type acpTurnUsageMeta struct {
	InputTokens       int64   `json:"inputTokens"`
	OutputTokens      int64   `json:"outputTokens"`
	CacheReadTokens   int64   `json:"cacheReadTokens"`
	CachedReadTokens  int64   `json:"cachedReadTokens"`
	CacheWriteTokens  int64   `json:"cacheWriteTokens"`
	CachedWriteTokens int64   `json:"cachedWriteTokens"`
	ThoughtTokens     int64   `json:"thoughtTokens"`
	TotalTokens       int64   `json:"totalTokens"`
	CostUSD           float64 `json:"costUsd"`
}

type acpSessionUpdate struct {
	SessionUpdate string            `json:"sessionUpdate"`
	Text          string            `json:"text"`
	Content       json.RawMessage   `json:"content"`
	ToolCallID    string            `json:"toolCallId"`
	Name          string            `json:"name"`
	Title         string            `json:"title"`
	Kind          string            `json:"kind"`
	Status        string            `json:"status"`
	Diff          string            `json:"diff"`
	Locations     []acpPermLocation `json:"locations"`
	RawInput      json.RawMessage   `json:"rawInput"`
	RawOutput     json.RawMessage   `json:"rawOutput"`
	Entries       []acpPlanEntry    `json:"entries"`
	Usage         *acpUsageBody     `json:"usage"`
	Used          int64             `json:"used"`
	Size          int64             `json:"size"`
	Meta          *struct {
		Antigravity *struct {
			TurnUsage *acpTurnUsageMeta `json:"turnUsage"`
		} `json:"antigravity"`
	} `json:"_meta"`
}

type acpContentItem struct {
	Type    string `json:"type"`
	Text    string `json:"text"`
	Diff    string `json:"diff"`
	Path    string `json:"path"`
	OldText string `json:"oldText"`
	NewText string `json:"newText"`
	Content *struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
}

type acpDiffContent struct {
	Path    string
	Diff    string
	Added   int32
	Deleted int32
}

type acpPlanEntry struct {
	ID       string `json:"id"`
	Content  string `json:"content"`
	Priority string `json:"priority"`
	Status   string `json:"status"`
}

type acpUsageBody struct {
	InputTokens       int64   `json:"inputTokens"`
	OutputTokens      int64   `json:"outputTokens"`
	CacheReadTokens   int64   `json:"cacheReadTokens"`
	CachedReadTokens  int64   `json:"cachedReadTokens"`
	CacheWriteTokens  int64   `json:"cacheWriteTokens"`
	CachedWriteTokens int64   `json:"cachedWriteTokens"`
	ContextWindow     int64   `json:"contextWindow"`
	CostUSD           float64 `json:"costUsd"`
}

type acpPermLocation struct {
	Path string
}

func (l *acpPermLocation) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return err
		}
		l.Path = strings.TrimSpace(s)
		return nil
	}
	var obj struct {
		Path string `json:"path"`
		URI  string `json:"uri"`
	}
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return err
	}
	l.Path = firstNonEmpty(obj.Path, obj.URI)
	return nil
}

type acpPermissionParams struct {
	SessionID string           `json:"sessionId"`
	RequestID string           `json:"requestId"`
	ToolCall  *acpPermToolCall `json:"toolCall"`
	Options   []acpPermOption  `json:"options"`
	Scope     string           `json:"impactScope"`
}

type acpPermToolCall struct {
	Content    json.RawMessage   `json:"content"`
	Name       string            `json:"name"`
	Args       json.RawMessage   `json:"args"`
	ToolCallID string            `json:"toolCallId"`
	Title      string            `json:"title"`
	Kind       string            `json:"kind"`
	Locations  []acpPermLocation `json:"locations"`
	RawInput   json.RawMessage   `json:"rawInput"`
}

type acpPermOption struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
}

type acpElicitationParams struct {
	SessionID       string          `json:"sessionId"`
	ElicitationID   string          `json:"elicitationId"`
	Message         string          `json:"message"`
	Mode            string          `json:"mode"`
	RequestedSchema json.RawMessage `json:"requestedSchema"`
}

type acpPromptResult struct {
	StopReason string        `json:"stopReason"`
	Text       string        `json:"text"`
	Model      string        `json:"model"`
	Usage      *acpUsageBody `json:"usage"`
}

func (res acpInitResult) capabilities() acpServerCaps {
	method := ""
	if res.AgentCapabilities.SessionCapabilities.Resume != nil {
		method = acpMethodSessionResume
	} else if res.AgentCapabilities.LoadSession {
		method = acpMethodSessionLoad
	}
	return acpServerCaps{
		restoreMethod:                   method,
		supportsAntigravitySystemPrompt: res.AgentCapabilities.Meta.Antigravity.SystemPrompt.Append,
		supportsCloseSession:            res.AgentCapabilities.SessionCapabilities.Close != nil,
		supportsImagePrompt:             res.AgentCapabilities.PromptCapabilities.Image,
	}
}

func qwenExitPlan(options []acpPermOption) bool {
	var approve, keep bool
	for _, opt := range options {
		approve = approve || (opt.OptionID == "default" && opt.Kind == "allow_once")
		keep = keep || (opt.OptionID == "plan" && opt.Kind == "reject_once")
	}
	return approve && keep
}

func acpPermissionOutcome(tool, decision string, options []acpPermOption) map[string]string {
	id := acpPermissionChoice(tool, decision, options)
	if id == "" {
		return map[string]string{"outcome": "cancelled"}
	}
	return map[string]string{"outcome": "selected", "optionId": id}
}

func acpPermissionChoice(tool, decision string, options []acpPermOption) string {
	accept := decision == "accept" || decision == "acceptForSession"
	if tool == "qwen" && qwenExitPlan(options) {
		if accept {
			return "default"
		}
		return "plan"
	}
	if tool == "qwen" && decision == "acceptForSession" && slices.ContainsFunc(options, qwenSessionGrant) {
		return "proceed_always"
	}
	kind := "reject_once"
	if accept {
		kind = "allow_once"
	}
	for _, opt := range options {
		if opt.Kind == kind {
			return opt.OptionID
		}
	}
	return ""
}

func qwenSessionGrant(opt acpPermOption) bool {
	return opt.Kind == "allow_always" && opt.OptionID == "proceed_always"
}
