package adapters

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

const (
	claudeDispatchTool    = "mcp__solir-coordinator__project_dispatch_thread"
	claudeControlResponse = "control_response"
	claudeControlRequest  = "control_request"
	claudeDecline         = "decline"
	claudeAccept          = "accept"
)

type claudeControlRequestBody struct {
	Mode            string          `json:"mode"`
	Message         string          `json:"message"`
	RequestedSchema json.RawMessage `json:"requested_schema"`
	Subtype         string          `json:"subtype"`
	ToolName        string          `json:"tool_name"`
	Input           json.RawMessage `json:"input"`
}

type claudeControlResponseEnvelope struct {
	Type     string                    `json:"type"`
	Response claudeControlResponseBody `json:"response"`
}

type claudeControlResponseBody struct {
	Subtype   string `json:"subtype"`
	RequestID string `json:"request_id"`
	Response  any    `json:"response,omitempty"`
	Error     string `json:"error,omitempty"`
}

type claudeControlOutRequest struct {
	Type      string               `json:"type"`
	RequestID string               `json:"request_id"`
	Request   claudeControlOutBody `json:"request"`
}

type claudeControlOutBody struct {
	Subtype string `json:"subtype"`
}

type claudePendingControl struct {
	question    bool
	elicitation bool
	toolName    string
	rawInput    json.RawMessage
}

type claudeAskUserQuestionInput struct {
	Questions []struct {
		Question string            `json:"question"`
		Header   string            `json:"header"`
		Options  []UserInputOption `json:"options"`
	} `json:"questions"`
}

type claudeEditInput struct {
	FilePath  string `json:"file_path"`
	Path      string `json:"path"`
	OldString string `json:"old_string"`
	NewString string `json:"new_string"`
	Content   string `json:"content"`
	Edits     []struct {
		OldString string `json:"old_string"`
		NewString string `json:"new_string"`
	} `json:"edits"`
}

type claudeExitPlanInput struct {
	Plan string `json:"plan"`
}

func handleClaudeControlRequest(
	rec claudeNDJSONRecord,
	parsed *parsedTurnRequest,
	sess *activeClaudeSession,
) {
	if rec.Request == nil || strings.TrimSpace(rec.RequestID) == "" {
		return
	}
	if rec.Request.Subtype == "elicitation" {
		handleClaudeElicitation(rec, parsed, sess)
		return
	}
	if rec.Request.Subtype != "can_use_tool" {
		sess.refuseControl(rec.RequestID)
		return
	}
	toolName := strings.TrimSpace(rec.Request.ToolName)
	if toolName == "AskUserQuestion" {
		handleClaudeAskUserQuestion(rec.RequestID, rec.Request.Input, parsed, sess)
		return
	}
	if toolName == "ExitPlanMode" {
		handleClaudeExitPlanMode(rec.RequestID, rec.Request.Input, parsed)
	}
	if !sess.storePendingControl(rec.RequestID, claudePendingControl{
		toolName: toolName,
		rawInput: append(json.RawMessage(nil), rec.Request.Input...),
	}) {
		return
	}
	params := claudeToolParams(rec.Request.Input)
	_, command, filePath, title := classifyClaudeToolUse(toolName, params, parsed.scrub)
	target := firstNonEmpty(command, filePath, title, toolName)
	ev := parsed.baseEvent(EventApprovalNeeded)
	ev.Approval = &ApprovalPrompt{
		CoordinatorProject: parsed.claudeDispatchProject(rec.Request.ToolName, params),
		VerifiedPath:       parsed.claudePermissionPath(params),
		VerifiedCommand:    toolName == "Bash" && parsed.verifiesClaudeCommand(params),
		RequestID:          rec.RequestID,
		Kind:               claudeApprovalKind(toolName),
		Target:             parsed.scrub(target),
		ImpactScope:        parsed.scrub(fmt.Sprintf("Claude requests %s execution", toolName)),
	}
	parsed.sink(ev)
}

func (p *parsedTurnRequest) claudeDispatchProject(tool string, params map[string]any) string {
	if p.toolID != "claude" || tool != claudeDispatchTool || !mcpwire.HasDispatchPrompt(params) {
		return ""
	}
	return p.coordinatorProject()
}

func (p *parsedTurnRequest) claudePermissionPath(params map[string]any) string {
	path, _ := params["file_path"].(string)
	alternate, _ := params["path"].(string)
	return p.singlePermissionPath(path, alternate)
}

func (p *parsedTurnRequest) verifiesClaudeCommand(params map[string]any) bool {
	command, ok := params["command"].(string)
	if !ok || !p.verifiesCommand(command, "") {
		return false
	}
	for key, value := range params {
		switch key {
		case "command", "description", "timeout", "run_in_background":
		case "dangerouslyDisableSandbox":
			if value != false {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func claudeApprovalKind(toolName string) string {
	switch strings.ToLower(strings.TrimSpace(toolName)) {
	case "exitplanmode":
		return "exit_plan"
	case "read", "notebookread", "glob", "grep", "ls", "view_file", "search":
		return "workspace_read"
	case "edit", "write", "multiedit", "notebookedit", "file_change":
		return "workspace_write"
	case "bash", "shell", "command", "command_execution", "run_command":
		return "command_execution"
	default:
		return "tool_execution"
	}
}

func handleClaudeAskUserQuestion(
	requestID string,
	rawInput json.RawMessage,
	parsed *parsedTurnRequest,
	sess *activeClaudeSession,
) {
	var in claudeAskUserQuestionInput
	if err := json.Unmarshal(rawInput, &in); err != nil {
		sess.refuseControl(requestID)
		return
	}
	questions := make([]UserInputQuestion, 0, len(in.Questions))
	for idx, q := range in.Questions {
		questions = append(questions, UserInputQuestion{
			ID:         fmt.Sprintf("q-%d", idx+1),
			Header:     parsed.scrub(firstNonEmpty(q.Header, fmt.Sprintf("Question %d", idx+1))),
			Question:   parsed.scrub(q.Question),
			AllowOther: true,
			Options:    parsed.scrubOptions(q.Options),
		})
	}
	if len(questions) == 0 {
		sess.refuseControl(requestID)
		return
	}
	if !sess.storePendingControl(requestID, claudePendingControl{
		question: true, toolName: "AskUserQuestion",
		rawInput: append(json.RawMessage(nil), rawInput...),
	}) {
		return
	}
	ev := parsed.baseEvent(EventUserInputNeeded)
	ev.UserInput = &UserInputPrompt{
		RequestID: requestID,
		Questions: questions,
	}
	parsed.sink(ev)
}

func handleClaudeExitPlanMode(
	requestID string,
	rawInput json.RawMessage,
	parsed *parsedTurnRequest,
) {
	var in claudeExitPlanInput
	if err := json.Unmarshal(rawInput, &in); err == nil {
		if planText := parsed.scrub(strings.TrimSpace(in.Plan)); planText != "" {
			ev := parsed.baseEvent(EventPlanProposed)
			ev.BlockID = "claude-plan-" + requestID
			ev.Title = "Proposed Plan"
			ev.Text = planText
			parsed.sink(ev)
		}
	}

}

func buildClaudeUpdatedQuestionInput(rawInput json.RawMessage, answers map[string][]string) any {
	var base map[string]any
	if err := json.Unmarshal(rawInput, &base); err != nil || base == nil {
		base = map[string]any{}
	}
	var in claudeAskUserQuestionInput
	if err := json.Unmarshal(rawInput, &in); err != nil {
		base["answers"] = answers
		return base
	}
	mapped := make(map[string]string, len(in.Questions))
	for idx, q := range in.Questions {
		qID := fmt.Sprintf("q-%d", idx+1)
		vals := answers[qID]
		if len(vals) == 0 {
			vals = answers[q.Question]
		}
		if len(vals) > 0 {
			mapped[q.Question] = strings.Join(vals, ", ")
		}
	}
	base["answers"] = mapped
	return base
}

func claudeSynthesizedDiff(
	block claudeContentBlock,
	parsed *parsedTurnRequest,
	state *claudeTurnState,
) *CanonicalEvent {
	lower := strings.ToLower(strings.TrimSpace(block.Name))
	if lower != "edit" && lower != "write" && lower != "multiedit" {
		return nil
	}
	var in claudeEditInput
	if err := json.Unmarshal(block.Input, &in); err != nil {
		return nil
	}
	filePath := parsed.scrub(firstNonEmpty(in.FilePath, in.Path))
	if filePath == "" {
		return nil
	}
	diffText, added, deleted := synthesizeClaudeDiffPatch(lower, &in, parsed.scrub)
	if diffText == "" {
		return nil
	}
	ev := parsed.baseEvent(EventDiff)
	ev.BlockID = block.ID
	ev.Title = filePath
	ev.FilePath = filePath
	ev.ToolKind = "file_change"
	ev.ToolStatus = "completed"
	ev.AddedLines = added
	ev.DeletedLines = deleted
	ev.Text = diffText
	ev.Model = state.model
	return &ev
}

func synthesizeClaudeDiffPatch(
	toolLower string,
	in *claudeEditInput,
	scrub func(string) string,
) (string, int32, int32) {
	hunk := func(before, after string) (string, int32, int32) {
		return formatTextHunk(scrub(before), scrub(after))
	}
	if toolLower == "write" {
		return hunk("", in.Content)
	}
	if toolLower == "multiedit" && len(in.Edits) > 0 {
		var b strings.Builder
		var totalAdd, totalDel int32
		for _, ed := range in.Edits {
			chunk, a, d := hunk(ed.OldString, ed.NewString)
			b.WriteString(chunk)
			totalAdd += a
			totalDel += d
		}
		return b.String(), totalAdd, totalDel
	}
	return hunk(in.OldString, in.NewString)
}

func claudePermissionModeArg(req *parsedTurnRequest) string {
	if strings.EqualFold(req.collaborationMode, "plan") || req.readOnly {
		return "plan"
	}
	if req.approvalPolicy == "never" || req.approvalPolicy == "acceptEdits" {
		return "acceptEdits"
	}
	return "default"
}

func (s *activeClaudeSession) storePendingControl(requestID string, ctrl claudePendingControl) bool {
	s.ctrlMu.Lock()
	defer s.ctrlMu.Unlock()
	if s.pendingControls == nil {
		s.pendingControls = make(map[string]claudePendingControl)
	}
	if _, ok := s.pendingControls[requestID]; ok {
		return false
	}
	s.pendingControls[requestID] = ctrl
	return true
}

func (s *activeClaudeSession) takePendingControl(requestID string, question bool) (claudePendingControl, bool) {
	s.ctrlMu.Lock()
	defer s.ctrlMu.Unlock()
	ctrl, ok := s.pendingControls[requestID]
	if !ok || ctrl.question != question {
		return claudePendingControl{}, false
	}
	delete(s.pendingControls, requestID)
	return ctrl, true
}

func (s *activeClaudeSession) writeControlAllow(requestID string, updatedInput any) error {
	var parsedInput any = map[string]any{}
	if raw, ok := updatedInput.(json.RawMessage); ok && len(raw) > 0 {
		var obj any
		if err := json.Unmarshal(raw, &obj); err == nil && obj != nil {
			parsedInput = obj
		}
	} else if updatedInput != nil {
		parsedInput = updatedInput
	}
	return s.replyControl(requestID, map[string]any{"behavior": "allow", "updatedInput": parsedInput})
}

func (s *activeClaudeSession) writeControlDeny(requestID, message string) error {
	return s.replyControl(requestID, map[string]any{"behavior": "deny", "message": firstNonEmpty(message, "Action denied by Solir user")})
}

func (s *activeClaudeSession) replyControl(id string, result map[string]any) error {
	body := claudeControlResponseBody{Subtype: "success", RequestID: id, Response: result}
	return s.writeStdinJSON(claudeControlResponseEnvelope{Type: claudeControlResponse, Response: body})
}

func (s *activeClaudeSession) writeControlInterrupt() error {
	return s.writeStdinJSON(claudeControlOutRequest{
		Type:      claudeControlRequest,
		RequestID: "solir-interrupt",
		Request:   claudeControlOutBody{Subtype: "interrupt"},
	})
}

func (s *activeClaudeSession) writeStdinJSON(payload any) error {
	s.stdinMu.Lock()
	defer s.stdinMu.Unlock()
	if !s.stdinOpen || s.stdin == nil {
		return ErrSessionNotActive
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	if _, err := s.stdin.Write(raw); err != nil {
		s.stdinOpen = false
		agentio.Close(s.stdin, "claude stdin")
		return err
	}
	return nil
}

func (s *activeClaudeSession) refuseControl(id string) {
	err := s.writeStdinJSON(claudeControlResponseEnvelope{Type: claudeControlResponse, Response: claudeControlResponseBody{Subtype: "error", RequestID: id, Error: "Unsupported control request"}})
	if err != nil {
		s.cancel()
	}
}

func handleClaudeElicitation(rec claudeNDJSONRecord, p *parsedTurnRequest, s *activeClaudeSession) {
	r := rec.Request
	if r.Mode != "" && r.Mode != "form" {
		if err := s.answerElicitation(rec.RequestID, nil); err != nil {
			s.cancel()
		}
		return
	}
	if !s.storePendingControl(rec.RequestID, claudePendingControl{question: true, elicitation: true}) {
		return
	}
	ev := p.baseEvent(EventUserInputNeeded)
	ev.UserInput = elicitationPrompt(rec.RequestID, r.Message, r.RequestedSchema, p.scrub)
	p.sink(ev)
}

func (s *activeClaudeSession) answerElicitation(id string, answers map[string][]string) error {
	result := map[string]any{"action": claudeDecline}
	if len(answers) > 0 {
		result["action"] = claudeAccept
		result["content"] = elicitationContent(answers)
	}
	return s.replyControl(id, result)
}
