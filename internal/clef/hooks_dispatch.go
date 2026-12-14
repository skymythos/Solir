package clef

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
)

type permissionHookDispatchedKey struct{}

func withPermissionHookDispatched(ctx context.Context) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, permissionHookDispatchedKey{}, true)
}

func hasPermissionHookDispatched(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	val, _ := ctx.Value(permissionHookDispatchedKey{}).(bool)
	return val
}

func hookBlockedError(reason string) error {
	detail := strings.TrimSpace(reason)
	if detail == "" {
		detail = "blocked by lifecycle hook"
	}
	return &RemoteRPCError{
		Code:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
		Reason:  "HOOK_BLOCKED",
		Domain:  DomainClef,
		I18NKey: "err.permission_denied",
		Detail:  detail,
	}
}

func isBlockableHookEvent(event clefpb.HookEventKind) bool {
	switch event {
	case clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_MODEL_REQUEST,
		clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE,
		clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST,
		clefpb.HookEventKind_HOOK_EVENT_KIND_USER_PROMPT_SUBMIT,
		clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_COMPACT:
		return true
	default:
		return false
	}
}

func (g *Gateway) dispatchHook(
	ctx context.Context,
	projectID, sessionID string,
	event clefpb.HookEventKind,
	matchTarget string,
	payload map[string]any,
) (bool, string) {
	if g == nil || g.hooksEngine == nil {
		return false, ""
	}
	pid := g.resolveHookProjectID(projectID, sessionID)
	projectDir := g.resolveProjectDir(pid)
	payloadJSON := g.buildScrubbedHookPayload(pid, sessionID, event, matchTarget, payload)
	hookCtx := g.resolveHookContext(ctx)

	results, err := g.hooksEngine.Dispatch(hookCtx, pid, projectDir, event, matchTarget, payloadJSON)
	if err != nil {
		slog.Warn(
			"lifecycle hook dispatch failed",
			"event", hooks.HookEventKindName(event),
			"projectId", pid,
			"sessionId", sessionID,
			"err", err,
		)
	}
	if !isBlockableHookEvent(event) {
		return false, ""
	}
	return g.extractHookBlockReason(results)
}

func (g *Gateway) resolveHookProjectID(projectID, sessionID string) string {
	pid := strings.TrimSpace(projectID)
	if pid != "" {
		return pid
	}
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return ""
	}
	if sess := g.sessionSnapshot(sid); sess != nil {
		return strings.TrimSpace(sess.GetProjectId())
	}
	return ""
}

func (g *Gateway) resolveHookContext(ctx context.Context) context.Context {
	if ctx != nil {
		return ctx
	}
	if g.baseCtx != nil {
		return g.baseCtx
	}
	return context.Background()
}

func (g *Gateway) buildScrubbedHookPayload(
	projectID, sessionID string,
	event clefpb.HookEventKind,
	matchTarget string,
	extra map[string]any,
) string {
	body := make(map[string]any, len(extra)+4)
	maps.Copy(body, extra)
	body["event"] = hooks.HookEventKindName(event)
	if projectID != "" {
		body["projectId"] = projectID
	}
	if strings.TrimSpace(sessionID) != "" {
		body["sessionId"] = strings.TrimSpace(sessionID)
	}
	if strings.TrimSpace(matchTarget) != "" {
		body["matchTarget"] = strings.TrimSpace(matchTarget)
	}
	raw, err := json.Marshal(body)
	if err != nil {
		slog.Warn("marshal hook payload failed", "event", hooks.HookEventKindName(event), "err", err)
		return "{}"
	}
	if g.scrubber == nil {
		return string(raw)
	}
	return g.scrubber.ScrubString(string(raw))
}

func (g *Gateway) extractHookBlockReason(results []*clefpb.HooksTestResponse) (bool, string) {
	for _, res := range results {
		if res == nil || !res.GetExecuted() || res.GetExitCode() != 2 {
			continue
		}
		reason := strings.TrimSpace(res.GetStderr())
		if reason == "" {
			reason = strings.TrimSpace(res.GetStdout())
		}
		if reason == "" {
			reason = fmt.Sprintf("blocked by lifecycle hook %s", res.GetHookId())
		}
		if g.scrubber != nil {
			reason = g.scrubber.ScrubString(reason)
		}
		return true, reason
	}
	return false, ""
}
