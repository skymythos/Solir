package adapters

import (
	"encoding/json"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

const (
	codexThreadBackgroundTerminalsList      = "thread/backgroundTerminals/list"
	codexThreadBackgroundTerminalsTerminate = "thread/backgroundTerminals/terminate"
	codexMcpServerResourceRead              = "mcpServer/resource/read"
	codexTurnSteer                          = "turn/steer"
	codexTurnInterrupt                      = "turn/interrupt"
	codexThreadCompactStart                 = "thread/compact/start"
	codexAccountSessionList                 = "accountSession/list"
	codexModelList                          = "model/list"
	codexConfigRead                         = "config/read"
	codexThreadStart                        = "thread/start"
	codexThreadTurnsList                    = "thread/turns/list"
	codexThreadImagesRead                   = "thread/images/read"
	codexThreadMemoryModeSet                = "thread/memoryMode/set"
	codexThreadMemoryRead                   = "thread/memory/read"
	codexTurnStart                          = "turn/start"
	codexInitialize                         = "initialize"
	codexInitialized                        = "initialized"
	codexThreadSampleCancel                 = "thread/sample/cancel"
	codexThreadSample                       = "thread/sample"
)

type codexInitializeParams struct {
	ClientInfo   agentio.ClientInfo `json:"clientInfo"`
	Capabilities map[string]bool    `json:"capabilities,omitempty"`
}

type codexThreadStartParams struct {
	RawEvents             bool            `json:"experimentalRawEvents,omitempty"`
	Config                map[string]bool `json:"config,omitempty"`
	Cwd                   string          `json:"cwd,omitempty"`
	Model                 string          `json:"model,omitempty"`
	DeveloperInstructions string          `json:"developerInstructions,omitempty"`
	ApprovalPolicy        string          `json:"approvalPolicy,omitempty"`
	ApprovalsReviewer     string          `json:"approvalsReviewer,omitempty"`
	Sandbox               string          `json:"sandbox,omitempty"`
	Ephemeral             bool            `json:"ephemeral,omitempty"`
}

type codexThreadStartResult struct {
	ThreadID string `json:"threadId"`
	Thread   *struct {
		ID string `json:"id"`
	} `json:"thread"`
}

type codexInputItem struct {
	Type string `json:"type"`
	Text string `json:"text,omitempty"`
	Path string `json:"path,omitempty"`
	URL  string `json:"url,omitempty"`
}

type codexCollaborationSettings struct {
	Model  string `json:"model"`
	Effort string `json:"reasoning_effort,omitempty"`
}

type codexCollaborationMode struct {
	Mode     string                      `json:"mode"`
	Settings *codexCollaborationSettings `json:"settings,omitempty"`
}

type codexSandboxPolicy struct {
	Type          string `json:"type"`
	NetworkAccess string `json:"networkAccess"`
}

func (k codexWorkerKey) hostSandbox(p *parsedTurnRequest) bool {
	if k.allowDirect || k.readOnly != p.readOnly || k.workDir != p.workDir {
		return false
	}
	if p.readOnly {
		return p.sandboxMode == ""
	}
	return p.hostWorkspace == p.workDir && filepath.IsAbs(p.workDir) &&
		p.sandboxMode == "workspace-write" && p.approvalPolicy == "untrusted" &&
		(p.permissionMode == "auto" || p.permissionMode == "full")
}

func (w *codexWorker) turnSandbox(p *parsedTurnRequest) *codexSandboxPolicy {
	if !w.key.hostSandbox(p) || !w.Seatbelt() {
		return nil
	}
	return &codexSandboxPolicy{Type: "externalSandbox", NetworkAccess: "restricted"}
}

type codexTurnStartParams struct {
	binding           *codexModelSession
	SandboxPolicy     *codexSandboxPolicy     `json:"sandboxPolicy,omitempty"`
	ThreadID          string                  `json:"threadId"`
	Input             []codexInputItem        `json:"input"`
	Model             string                  `json:"model,omitempty"`
	Effort            string                  `json:"effort,omitempty"`
	CollaborationMode *codexCollaborationMode `json:"collaborationMode,omitempty"`
}

type codexTurnStartResult struct {
	TurnID string `json:"turnId"`
	Turn   *struct {
		ID string `json:"id"`
	} `json:"turn"`
}

type codexTurnSteerParams struct {
	ThreadID       string           `json:"threadId"`
	ExpectedTurnID string           `json:"expectedTurnId,omitempty"`
	Input          []codexInputItem `json:"input"`
}

type codexTurnInterruptParams struct {
	ThreadID string `json:"threadId"`
	TurnID   string `json:"turnId,omitempty"`
}

type codexNotificationHeader struct {
	ThreadID string `json:"threadId"`
	TurnID   string `json:"turnId"`
	Turn     *struct {
		ID       string `json:"id"`
		ThreadID string `json:"threadId"`
	} `json:"turn"`
}

type codexDeltaParams struct {
	ItemID  string `json:"itemId"`
	Delta   string `json:"delta"`
	Text    string `json:"text"`
	Summary string `json:"summary"`
}

type codexPlanParams struct {
	ItemID      string          `json:"itemId"`
	Delta       string          `json:"delta"`
	Objective   string          `json:"objective"`
	Explanation string          `json:"explanation"`
	Steps       []codexPlanStep `json:"steps"`
	Plan        []codexPlanStep `json:"plan"`
}

type codexPlanStep struct {
	ID     string `json:"id"`
	Step   string `json:"step"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

type codexDiffParams struct {
	ItemID string `json:"itemId"`
	Diff   string `json:"diff"`
	Patch  string `json:"patch"`
	Title  string `json:"title"`
}

type codexTokenUsageParams struct {
	codexTokenBreakdown
	TokenUsage *codexTokenUsageBox  `json:"tokenUsage"`
	Usage      *codexTokenBreakdown `json:"usage"`
}

type codexTokenUsageBox struct {
	Total              *codexTokenBreakdown `json:"total"`
	Last               *codexTokenBreakdown `json:"last"`
	ModelContextWindow int64                `json:"modelContextWindow"`
}

type codexTokenBreakdown struct {
	InputTokens           int64   `json:"inputTokens"`
	OutputTokens          int64   `json:"outputTokens"`
	CachedInputTokens     int64   `json:"cachedInputTokens"`
	CacheWriteTokens      int64   `json:"cacheWriteTokens"`
	CacheWriteInputTokens int64   `json:"cacheWriteInputTokens"`
	CostUSD               float64 `json:"costUsd"`
}

type codexApprovalParams struct {
	RequestID              string          `json:"requestId"`
	ApprovalID             string          `json:"approvalId"`
	ItemID                 string          `json:"itemId"`
	CallID                 string          `json:"callId"`
	Kind                   string          `json:"kind"`
	Command                string          `json:"command"`
	ParsedCmd              []string        `json:"parsedCmd"`
	Target                 string          `json:"target"`
	GrantRoot              string          `json:"grantRoot"`
	Cwd                    string          `json:"cwd"`
	Reason                 string          `json:"reason"`
	ImpactScope            string          `json:"impactScope"`
	Permissions            json.RawMessage `json:"permissions"`
	AdditionalPermissions  json.RawMessage `json:"additionalPermissions"`
	NetworkApprovalContext json.RawMessage `json:"networkApprovalContext"`
}

type codexErrorDetail struct {
	Message        string          `json:"message"`
	CodexErrorInfo json.RawMessage `json:"codexErrorInfo,omitempty"`
}

type codexErrorNotificationParams struct {
	WillRetry bool              `json:"willRetry"`
	Error     *codexErrorDetail `json:"error"`
}

type codexTurnCompletedParams struct {
	ThreadID string            `json:"threadId"`
	Status   string            `json:"status"`
	Text     string            `json:"text"`
	Error    *codexErrorDetail `json:"error"`
	Turn     *struct {
		ID     string            `json:"id"`
		Status string            `json:"status"`
		Error  *codexErrorDetail `json:"error"`
	} `json:"turn"`
}

func resolveCodexWireModel(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if strings.EqualFold(trimmed, "auto") || strings.EqualFold(trimmed, "default") {
		return ""
	}
	return trimmed
}

func resolveCodexApprovalPolicy(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "untrusted", "on-request", "never":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "on-request"
	}
}

func resolveCodexSandboxMode(raw string, readOnly bool) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "read-only", "workspace-write", "danger-full-access":
		return strings.ToLower(strings.TrimSpace(raw))
	}
	if readOnly {
		return "read-only"
	}
	return "danger-full-access"
}

func buildCodexTurnInput(prompt string, attachments []string, images ...PromptImage) []codexInputItem {
	items := make([]codexInputItem, 0, 1+len(attachments))
	items = append(items, codexInputItem{Type: "text", Text: prompt})
	for _, raw := range attachments {
		p := strings.TrimSpace(raw)
		if isCodexImageAttachment(p) {
			items = append(items, codexInputItem{Type: "localImage", Path: p})
		}
	}
	for _, img := range images {
		items = append(items, codexInputItem{Type: "image", URL: "data:" + img.MIME + ";base64," + img.Data})
	}
	return items
}

func isCodexImageAttachment(path string) bool {
	if path == "" {
		return false
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif":
		return true
	default:
		return false
	}
}

func normalizeCodexApprovalDecision(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "accept", "once", "allow", "approved":
		return "accept"
	case "acceptforsession", "project", "session":
		return "acceptForSession"
	case "cancel", "abort":
		return "cancel"
	default:
		return "decline"
	}
}

func buildCodexApprovalResponsePayload(pending codexPendingApproval, decision string) any {
	normalized := normalizeCodexApprovalDecision(decision)
	if pending.method == mcpwire.CodexElicitation {
		return mcpwire.CodexToolAnswer(normalized == "accept" || normalized == "acceptForSession")
	}
	if pending.method == codexItemPermissionsRequestApproval {
		return buildCodexPermissionsPayload(pending.permissions, normalized)
	}
	return map[string]string{"decision": normalized}
}

func buildCodexPermissionsPayload(requested json.RawMessage, normalized string) map[string]any {
	if normalized != "accept" && normalized != "acceptForSession" {
		return map[string]any{"permissions": map[string]any{}, "scope": "turn"}
	}
	scope := "turn"
	if normalized == "acceptForSession" {
		scope = "session"
	}
	perms := any(map[string]any{})
	if len(requested) > 0 {
		perms = requested
	}
	return map[string]any{"permissions": perms, "scope": scope}
}

func parseCodexThreadID(raw json.RawMessage) string {
	var res codexThreadStartResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return ""
	}
	if res.Thread != nil && res.Thread.ID != "" {
		return res.Thread.ID
	}
	return strings.TrimSpace(res.ThreadID)
}

func parseCodexTurnID(raw json.RawMessage) string {
	var res codexTurnStartResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return ""
	}
	if res.Turn != nil && res.Turn.ID != "" {
		return res.Turn.ID
	}
	return strings.TrimSpace(res.TurnID)
}
