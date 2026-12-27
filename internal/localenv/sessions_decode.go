package localenv

import (
	"bytes"
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"time"
)

const (
	eventUserMessage      = "user_message"
	eventAgentMessage     = "agent_message"
	eventAssistantMessage = "assistant_message"
)

type parsedExternalSession struct {
	title         string
	projectCWD    string
	updatedAtUnix int64
	messages      []ImportedSessionMessage
}

type rawClaudeLine struct {
	Type      string            `json:"type"`
	CWD       string            `json:"cwd"`
	Timestamp json.RawMessage   `json:"timestamp"`
	Content   json.RawMessage   `json:"content"`
	Message   *rawClaudeMessage `json:"message"`
}

type rawClaudeMessage struct {
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
}

type rawContentBlock struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type rawCodexLine struct {
	Type      string          `json:"type"`
	CWD       string          `json:"cwd"`
	Timestamp json.RawMessage `json:"timestamp"`
	Payload   json.RawMessage `json:"payload"`
}

type rawCodexMetaPayload struct {
	ID        string          `json:"id"`
	CWD       string          `json:"cwd"`
	Timestamp json.RawMessage `json:"timestamp"`
}

type rawCodexItemPayload struct {
	Type    string          `json:"type"`
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
	Message string          `json:"message"`
	Text    string          `json:"text"`
}

type rawAntigravitySession struct {
	Title       string                  `json:"title"`
	CWD         string                  `json:"cwd"`
	ProjectCWD  string                  `json:"projectCwd"`
	ProjectCWDS string                  `json:"project_cwd"`
	ProjectDir  string                  `json:"projectDir"`
	ProjectDirS string                  `json:"project_dir"`
	Workspace   string                  `json:"workspace"`
	LastUpdated json.RawMessage         `json:"lastUpdated"`
	UpdatedAt   json.RawMessage         `json:"updatedAt"`
	UpdatedAtS  json.RawMessage         `json:"updated_at"`
	StartTime   json.RawMessage         `json:"startTime"`
	Messages    []rawAntigravityMessage `json:"messages"`
}

type rawAntigravityMessage struct {
	Role      string            `json:"role"`
	Type      string            `json:"type"`
	Content   json.RawMessage   `json:"content"`
	Text      string            `json:"text"`
	Parts     []rawContentBlock `json:"parts"`
	Timestamp json.RawMessage   `json:"timestamp"`
}

func parseClaudeSessionJSONL(raw []byte) parsedExternalSession {
	var out parsedExternalSession
	for line := range bytes.SplitSeq(raw, []byte("\n")) {
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) == 0 {
			continue
		}
		var entry rawClaudeLine
		if err := json.Unmarshal(trimmed, &entry); err != nil {
			continue
		}
		applyClaudeLine(&out, &entry)
	}
	return out
}

func (out *parsedExternalSession) observeMetadata(cwd string, timestamp json.RawMessage) int64 {
	if out.projectCWD == "" {
		out.projectCWD = strings.TrimSpace(cwd)
	}
	ts := parseFlexibleTimestamp(timestamp)
	out.updatedAtUnix = max(out.updatedAtUnix, ts)
	return ts
}

func applyClaudeLine(out *parsedExternalSession, entry *rawClaudeLine) {
	ts := out.observeMetadata(entry.CWD, entry.Timestamp)
	role := normalizeClaudeRole(entry.Type, entry.Message)
	if role == "" {
		return
	}
	content := extractClaudeMessageText(entry)
	if content == "" {
		return
	}
	out.messages = append(out.messages, ImportedSessionMessage{
		Role:          role,
		Content:       content,
		TimestampUnix: ts,
	})
}

func normalizeClaudeRole(lineType string, msg *rawClaudeMessage) string {
	switch strings.ToLower(strings.TrimSpace(lineType)) {
	case "user":
		return "user"
	case "assistant":
		return "assistant"
	}
	if msg == nil {
		return ""
	}
	switch strings.ToLower(strings.TrimSpace(msg.Role)) {
	case "user":
		return "user"
	case "assistant":
		return "assistant"
	default:
		return ""
	}
}

func extractClaudeMessageText(entry *rawClaudeLine) string {
	if entry.Message != nil && len(entry.Message.Content) > 0 {
		return extractJSONContentText(entry.Message.Content)
	}
	if len(entry.Content) > 0 {
		return extractJSONContentText(entry.Content)
	}
	return ""
}

func parseCodexSessionJSONL(raw []byte) parsedExternalSession {
	var out parsedExternalSession
	for line := range bytes.SplitSeq(raw, []byte("\n")) {
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) == 0 {
			continue
		}
		var entry rawCodexLine
		if err := json.Unmarshal(trimmed, &entry); err != nil {
			continue
		}
		applyCodexLine(&out, &entry)
	}
	return out
}

func applyCodexLine(out *parsedExternalSession, entry *rawCodexLine) {
	ts := out.observeMetadata(entry.CWD, entry.Timestamp)
	kind := strings.ToLower(strings.TrimSpace(entry.Type))
	switch kind {
	case "session_meta", "turn_context":
		applyCodexMetaPayload(out, entry.Payload)
	case "response_item", "event_msg":
		msg, ok := parseCodexMessage(kind, entry.Payload, ts)
		appendCodexMessageDedup(out, msg, ok)
	}
}

func applyCodexMetaPayload(out *parsedExternalSession, rawPayload json.RawMessage) {
	if len(rawPayload) == 0 {
		return
	}
	var meta rawCodexMetaPayload
	if err := json.Unmarshal(rawPayload, &meta); err != nil {
		return
	}
	out.observeMetadata(meta.CWD, meta.Timestamp)
}

func parseCodexMessage(kind string, rawPayload json.RawMessage, ts int64) (ImportedSessionMessage, bool) {
	if len(rawPayload) == 0 {
		return ImportedSessionMessage{}, false
	}
	var item rawCodexItemPayload
	if err := json.Unmarshal(rawPayload, &item); err != nil {
		return ImportedSessionMessage{}, false
	}
	role, content := codexMessageFields(kind, item)
	if role == "" || content == "" {
		return ImportedSessionMessage{}, false
	}
	return ImportedSessionMessage{Role: role, Content: content, TimestampUnix: ts}, true
}

func codexMessageFields(kind string, item rawCodexItemPayload) (string, string) {
	if kind == "event_msg" {
		return normalizeCodexEventRole(item.Type, item.Role), firstNonEmpty(item.Message, item.Text, extractJSONContentText(item.Content))
	}
	itemType := strings.ToLower(strings.TrimSpace(item.Type))
	if itemType != "" && itemType != "message" {
		return "", ""
	}
	return normalizeStandardRole(item.Role), firstNonEmpty(extractJSONContentText(item.Content), item.Message, item.Text)
}

func normalizeCodexEventRole(eventType, role string) string {
	switch strings.ToLower(strings.TrimSpace(eventType)) {
	case eventUserMessage:
		return "user"
	case eventAgentMessage, eventAssistantMessage:
		return "assistant"
	default:
		return normalizeStandardRole(role)
	}
}

func appendCodexMessageDedup(out *parsedExternalSession, msg ImportedSessionMessage, ok bool) {
	if !ok {
		return
	}
	if n := len(out.messages); n > 0 {
		last := out.messages[n-1]
		if last.Role == msg.Role && last.Content == msg.Content {
			return
		}
	}
	out.messages = append(out.messages, msg)
}

func parseAntigravitySessionJSON(raw []byte) parsedExternalSession {
	var doc rawAntigravitySession
	if err := json.Unmarshal(raw, &doc); err != nil {
		return parsedExternalSession{}
	}
	out := parsedExternalSession{
		title: strings.TrimSpace(doc.Title),
		projectCWD: firstNonEmpty(
			doc.CWD,
			doc.ProjectCWD,
			doc.ProjectCWDS,
			doc.ProjectDir,
			doc.ProjectDirS,
			doc.Workspace,
		),
		updatedAtUnix: maxTimestamp(
			parseFlexibleTimestamp(doc.LastUpdated),
			parseFlexibleTimestamp(doc.UpdatedAt),
			parseFlexibleTimestamp(doc.UpdatedAtS),
			parseFlexibleTimestamp(doc.StartTime),
		),
	}
	for _, m := range doc.Messages {
		role := normalizeAntigravityRole(m.Role, m.Type)
		if role == "" {
			continue
		}
		content := extractAntigravityMessageText(m)
		if content == "" {
			continue
		}
		ts := parseFlexibleTimestamp(m.Timestamp)
		if ts > out.updatedAtUnix {
			out.updatedAtUnix = ts
		}
		out.messages = append(out.messages, ImportedSessionMessage{
			Role:          role,
			Content:       content,
			TimestampUnix: ts,
		})
	}
	return out
}

func normalizeStandardRole(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "user", "human":
		return "user"
	case "assistant":
		return "assistant"
	default:
		return ""
	}
}

func normalizeAntigravityRole(role, msgType string) string {
	for _, candidate := range []string{role, msgType} {
		switch strings.ToLower(strings.TrimSpace(candidate)) {
		case "user", "human":
			return "user"
		case "assistant", "gemini", "model", "agent":
			return "assistant"
		}
	}
	return ""
}

func extractAntigravityMessageText(m rawAntigravityMessage) string {
	if text := extractJSONContentText(m.Content); text != "" {
		return text
	}
	if trimmed := strings.TrimSpace(m.Text); trimmed != "" {
		return trimmed
	}
	return joinTextBlocks(m.Parts)
}

func extractJSONContentText(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return ""
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err == nil {
			return strings.TrimSpace(s)
		}
		return ""
	}
	if trimmed[0] != '[' {
		return ""
	}
	var blocks []rawContentBlock
	if err := json.Unmarshal(trimmed, &blocks); err != nil {
		return ""
	}
	return joinTextBlocks(blocks)
}

func joinTextBlocks(blocks []rawContentBlock) string {
	parts := make([]string, 0, len(blocks))
	for _, blk := range blocks {
		if !isTextContentBlockType(blk.Type) {
			continue
		}
		if text := strings.TrimSpace(blk.Text); text != "" {
			parts = append(parts, text)
		}
	}
	return strings.Join(parts, "\n")
}

func isTextContentBlockType(blockType string) bool {
	switch strings.ToLower(strings.TrimSpace(blockType)) {
	case "", "text", "input_text", "output_text":
		return true
	default:
		return false
	}
}

func parseFlexibleTimestamp(raw json.RawMessage) int64 {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return 0
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return 0
		}
		return parseTimestampString(s)
	}
	return parseTimestampNumber(string(trimmed))
}

func parseTimestampString(raw string) int64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return max(t.Unix(), 0)
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return max(t.Unix(), 0)
	}
	return parseTimestampNumber(s)
}

func parseTimestampNumber(raw string) int64 {
	if v, err := strconv.ParseInt(raw, 10, 64); err == nil {
		return normalizeUnixEpoch(v)
	}
	if f, err := strconv.ParseFloat(raw, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return normalizeUnixEpoch(int64(f))
	}
	return 0
}

func normalizeUnixEpoch(v int64) int64 {
	if v <= 0 {
		return 0
	}
	if v >= sessionTimestampMillisMin {
		return v / 1000
	}
	return v
}
