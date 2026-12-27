package adapters

import "encoding/json"

type claudeUserLine struct {
	Type    string            `json:"type"`
	Message claudeUserMessage `json:"message"`
}

type claudeUserMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

type claudeNDJSONRecord struct {
	ParentToolUseID string                      `json:"parent_tool_use_id"`
	UUID            string                      `json:"uuid"`
	Type            string                      `json:"type"`
	Subtype         string                      `json:"subtype"`
	SessionID       string                      `json:"session_id"`
	RequestID       string                      `json:"request_id"`
	Request         *claudeControlRequestBody   `json:"request"`
	Model           string                      `json:"model"`
	Suggestion      string                      `json:"suggestion"`
	Result          string                      `json:"result"`
	IsError         bool                        `json:"is_error"`
	TotalCostUSD    float64                     `json:"total_cost_usd"`
	Usage           *claudeUsage                `json:"usage"`
	ModelUsage      map[string]claudeModelUsage `json:"modelUsage"`
	Delta           *claudeDelta                `json:"delta"`
	Event           *claudeStreamEvent          `json:"event"`
	Message         *claudeMessage              `json:"message"`
	Error           *claudeErrorBody            `json:"error"`
}

type claudeStreamEvent struct {
	Type  string       `json:"type"`
	Delta *claudeDelta `json:"delta"`
	Usage *claudeUsage `json:"usage"`
}

type claudeDelta struct {
	Type     string `json:"type"`
	Text     string `json:"text"`
	Thinking string `json:"thinking"`
}

type claudeMessage struct {
	Model   string               `json:"model"`
	Usage   *claudeUsage         `json:"usage"`
	Content []claudeContentBlock `json:"content"`
}

type claudeContentBlock struct {
	Type      string          `json:"type"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Text      string          `json:"text"`
	Thinking  string          `json:"thinking"`
	Input     json.RawMessage `json:"input"`
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
	Content   json.RawMessage `json:"content"`
}

type claudeUsage struct {
	InputTokens              int64 `json:"input_tokens"`
	OutputTokens             int64 `json:"output_tokens"`
	CacheReadInputTokens     int64 `json:"cache_read_input_tokens"`
	CacheCreationInputTokens int64 `json:"cache_creation_input_tokens"`
}

type claudeModelUsage struct {
	InputTokens              int64   `json:"inputTokens"`
	OutputTokens             int64   `json:"outputTokens"`
	CacheReadInputTokens     int64   `json:"cacheReadInputTokens"`
	CacheCreationInputTokens int64   `json:"cacheCreationInputTokens"`
	CostUSD                  float64 `json:"costUSD"`
}

type claudeErrorBody struct {
	Type    string `json:"type"`
	Message string `json:"message"`
}

type claudeTodoInput struct {
	Todos []claudeTodoItem `json:"todos"`
}

type claudeTodoItem struct {
	ID         string `json:"id"`
	Content    string `json:"content"`
	Status     string `json:"status"`
	ActiveForm string `json:"activeForm"`
}

type claudeTaskInput struct {
	Description  string `json:"description"`
	Prompt       string `json:"prompt"`
	SubagentType string `json:"subagent_type"`
	Model        string `json:"model"`
}
