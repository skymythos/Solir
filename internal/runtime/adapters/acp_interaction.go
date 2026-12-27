package adapters

import (
	"encoding/json"
	"fmt"
	"strings"
)

type acpPendingRequest struct {
	rpcID    json.RawMessage
	input    func(map[string][]string) any
	approval func(string) any
}

func (s *acpActiveSession) recordPendingRequest(id string, req acpPendingRequest) bool {
	if id == "" || normalizeRPCID(req.rpcID) == "" || (req.input == nil) == (req.approval == nil) {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.requests[id]; s.finished || ok {
		return false
	}
	for _, pending := range s.requests {
		if string(pending.rpcID) == string(req.rpcID) {
			return false
		}
	}
	s.requests[id] = req
	return true
}

func (s *acpActiveSession) popPendingRequest(id string, input bool) (acpPendingRequest, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	req, ok := s.requests[id]
	if !ok || (req.input != nil) != input {
		return acpPendingRequest{}, false
	}
	delete(s.requests, id)
	return req, true
}

func (s *acpActiveSession) requestID(parsed *parsedTurnRequest) string {
	return fmt.Sprintf("acp-%d-%s", s.worker.seq.Add(1), parsed.runID)
}

func (s *acpActiveSession) askApproval(env jsonRPCEnvelope, parsed *parsedTurnRequest, prompt *ApprovalPrompt, reply func(string) any) {
	id := s.requestID(parsed)
	if !s.recordPendingRequest(id, acpPendingRequest{rpcID: env.ID, approval: reply}) {
		return
	}
	prompt.RequestID = id
	ev := parsed.baseEvent(EventApprovalNeeded)
	ev.BlockID, ev.Approval = id, prompt
	parsed.sink(ev)
}

func (s *acpActiveSession) askInput(env jsonRPCEnvelope, parsed *parsedTurnRequest, prompt *UserInputPrompt, reply func(map[string][]string) any) {
	id := s.requestID(parsed)
	if !s.recordPendingRequest(id, acpPendingRequest{rpcID: env.ID, input: reply}) {
		return
	}
	prompt.RequestID = id
	ev := parsed.baseEvent(EventUserInputNeeded)
	ev.BlockID, ev.UserInput = id, prompt
	parsed.sink(ev)
}

func (w *acpWorker) respond(id json.RawMessage, result any, rpcErr *jsonRPCError) error {
	return writeJSONLine(w.stdin, &w.writeMu, jsonRPCResponse{
		JSONRPC: "2.0", ID: id, Result: result, Error: rpcErr,
	})
}

func (w *acpWorker) rejectReverseRequest(id json.RawMessage) {
	if normalizeRPCID(id) == "" {
		return
	}
	if err := w.respond(id, nil, &jsonRPCError{Code: -32602, Message: "Invalid or inactive ACP session request"}); err != nil {
		w.failAll(err)
	}
}

func (p *ACPPool) RespondApproval(sessionID, requestID, decision string) error {
	s := p.lookupActiveSession(strings.TrimSpace(sessionID))
	if s == nil {
		return ErrSessionNotActive
	}
	req, ok := s.popPendingRequest(strings.TrimSpace(requestID), false)
	if !ok {
		return fmt.Errorf("%w: permission request not pending", ErrInvalidRequest)
	}
	return s.worker.respond(req.rpcID, req.approval(decision), nil)
}

func (p *ACPPool) RespondUserInput(sessionID, requestID string, answers map[string][]string) error {
	s := p.lookupActiveSession(strings.TrimSpace(sessionID))
	if s == nil {
		return ErrSessionNotActive
	}
	req, ok := s.popPendingRequest(strings.TrimSpace(requestID), true)
	if !ok {
		return fmt.Errorf("%w: input request not pending", ErrInvalidRequest)
	}
	return s.worker.respond(req.rpcID, req.input(answers), nil)
}

func isACPPriorityMethod(method string) bool {
	switch method {
	case acpMethodSessionRequestPermission, acpMethodElicitationCreate, grokAskUser, grokExitPlan, grokElicit:
		return true
	}
	return false
}

func (s *acpActiveSession) handleReverseRequest(env jsonRPCEnvelope, p *parsedTurnRequest) {
	if normalizeRPCID(env.ID) == "" {
		return
	}
	switch {
	case env.Method == acpMethodElicitationCreate && p.toolID != "dsh":
		s.askForm(env, p, "action")
	case p.toolID == "grok" && env.Method == grokElicit:
		s.askForm(env, p, "outcome")
	case p.toolID == "grok" && env.Method == grokAskUser:
		s.askGrokQuestions(env, p)
	case p.toolID == "grok" && env.Method == grokExitPlan:
		s.askGrokExitPlan(env, p)
	default:
		if err := s.worker.respond(env.ID, nil, &jsonRPCError{Code: -32601, Message: "Unsupported client method"}); err != nil {
			s.worker.failAll(err)
		}
	}
}

func (s *acpActiveSession) decline(env jsonRPCEnvelope, field, outcome string) {
	if err := s.worker.respond(env.ID, map[string]string{field: outcome}, nil); err != nil {
		s.worker.failAll(err)
	}
}

func (s *acpActiveSession) askForm(env jsonRPCEnvelope, parsed *parsedTurnRequest, field string) {
	var form acpElicitationParams
	if json.Unmarshal(env.Params, &form) != nil || (form.Mode != "" && form.Mode != "form") {
		s.decline(env, field, "decline")
		return
	}
	prompt := elicitationPrompt("", form.Message, form.RequestedSchema, parsed.scrub)
	s.askInput(env, parsed, prompt, func(answers map[string][]string) any {
		content := formAnswers(prompt.Questions, answers)
		if len(content) == 0 {
			return map[string]string{field: "decline"}
		}
		return map[string]any{field: "accept", "content": content}
	})
}

func formAnswers(questions []UserInputQuestion, answers map[string][]string) map[string]any {
	content := make(map[string]any, len(questions))
	for _, q := range questions {
		values := answers[q.ID]
		if len(values) == 0 {
			continue
		}
		if q.MultiSelect {
			content[q.ID] = values
			continue
		}
		content[q.ID] = values[0]
	}
	return content
}
