package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func a2uiCoordinatorToolDef() piruntime.ToolDef {
	return piruntime.ToolDef{
		Name:        "ui_render_surface",
		Label:       "Render A2UI Surface",
		Description: "Render an interactive A2UI v1.0 surface block inside the current session timeline.",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"ndjson":   map[string]any{"type": "string", "description": "A2UI v1.0 NDJSON messages (one JSON object per line)"},
				"messages": map[string]any{"type": "array", "description": "Optional array of A2UI v1.0 message objects", "items": map[string]any{"type": "object"}},
			},
		},
	}
}

func (g *Gateway) coordRenderA2uiSurface(sessionID string, rawInput json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		NDJSON   string          `json:"ndjson"`
		Messages json.RawMessage `json:"messages"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid ui_render_surface input: %w", err)
	}
	rawPayload := strings.TrimSpace(in.NDJSON)
	if rawPayload == "" && len(in.Messages) > 0 {
		rawPayload = strings.TrimSpace(string(in.Messages))
	}
	parsed, err := parseA2uiNDJSON(rawPayload)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	toolID, _, _, _ := g.resolveA2uiTurnContext(sessionID)
	runID := fmt.Sprintf("ui-%d", time.Now().UTC().UnixNano())
	g.emitA2uiSurfaceBlocks(sessionID, runID, toolID, []parsedA2uiSurface{parsed})
	return jsonCoordinatorResult(map[string]any{
		"ok":         true,
		"surface_id": parsed.SurfaceID,
		"catalog_id": parsed.CatalogID,
		"block_id":   fmt.Sprintf("blk-a2ui-%s-0", runID),
	})
}

func (g *Gateway) opSessionA2uiAction(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	in, err := parseA2uiActionRequest(req.GetPayload())
	if err != nil {
		return nil, err
	}
	if err := g.verifyA2uiSurfaceBlock(in.SessionID, in.BlockID, in.SurfaceID); err != nil {
		return nil, err
	}

	toolID, model, effort, projectID := g.resolveA2uiTurnContext(in.SessionID)
	scrubbedAction := g.scrubber.ScrubString(in.ActionName)
	scrubbedContext := g.scrubber.ScrubString(in.ContextJSON)
	actionPrompt := formatA2uiActionPrompt(in.SurfaceID, in.SourceComponentID, scrubbedAction, scrubbedContext)
	if blocked, reason := g.dispatchHook(ctx, projectID, in.SessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_USER_PROMPT_SUBMIT, toolID, map[string]any{
		"prompt":    actionPrompt,
		"toolId":    toolID,
		"source":    "a2ui",
		"surfaceId": in.SurfaceID,
		"action":    scrubbedAction,
	}); blocked {
		return nil, hookBlockedError(reason)
	}
	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())

	userSeq, duplicate, err := g.recordA2uiActionEvent(in.SessionID, runID, toolID, scrubbedAction, scrubbedContext, in.IdempotencyKey)
	if err != nil {
		return nil, err
	}
	if duplicate {
		return &clefpb.SessionA2UiActionResponse{RunId: "", UserEventSeq: userSeq}, nil
	}

	sendReq := &clefpb.SendPromptRequest{
		SessionId:      in.SessionID,
		Prompt:         actionPrompt,
		ToolId:         toolID,
		Model:          model,
		Effort:         effort,
		ProjectId:      projectID,
		IdempotencyKey: in.IdempotencyKey,
	}
	effectivePrompt := g.resetWaveBudgetAndCoalesceWakeups(in.SessionID, actionPrompt)
	runParentCtx := context.WithoutCancel(ctx)
	go func() {
		if submitErr := g.cfg.Loop.Submit(runParentCtx, in.SessionID, func(runCtx context.Context) error {
			return g.executeAgentTurn(runCtx, conn, in.SessionID, runID, toolID, effectivePrompt, sendReq)
		}); submitErr != nil {
			slog.Debug("a2ui action loop submit ended", "sessionId", in.SessionID, "runId", runID, "err", submitErr)
		}
	}()

	return &clefpb.SessionA2UiActionResponse{RunId: runID, UserEventSeq: userSeq}, nil
}

func (g *Gateway) verifyA2uiSurfaceBlock(sessionID, blockID, surfaceID string) error {
	if g.cfg.Sessions == nil {
		return errors.New("sessionlog unavailable")
	}
	events, err := g.cfg.Sessions.Replay(sessionID, 0)
	if err != nil {
		return err
	}
	for _, ev := range slices.Backward(events) {

		if ev.BlockID != blockID {
			continue
		}
		if ev.BlockKind != sessionlog.BlockA2UI {
			return fmt.Errorf("block %q is not an A2UI surface", blockID)
		}
		var payload map[string]any
		if len(ev.Payload) > 0 {
			if uErr := json.Unmarshal(ev.Payload, &payload); uErr != nil {
				return fmt.Errorf("corrupt A2UI block %q metadata", blockID)
			}
		}
		storedSurfaceID, _ := payload["surfaceId"].(string)
		if storedSurfaceID != surfaceID {
			return fmt.Errorf("surface_id %q does not match block %q", surfaceID, blockID)
		}
		return nil
	}
	return fmt.Errorf("A2UI block %q not found in session %q", blockID, sessionID)
}

func (g *Gateway) resolveA2uiTurnContext(sessionID string) (toolID, model, effort, projectID string) {
	pref := g.sessionRunPreference(sessionID)
	toolID = pref.ToolID
	model = pref.Model
	effort = pref.Effort
	if sess := g.sessionSnapshot(sessionID); sess != nil {
		if toolID == "" {
			toolID = sess.GetToolId()
		}
		projectID = sess.GetProjectId()
	}
	toolID = fallbackStr(toolID, "claude")
	return toolID, model, effort, projectID
}

func (g *Gateway) recordA2uiActionEvent(
	sessionID, runID, toolID, actionName, contextJSON, idempotencyKey string,
) (int64, bool, error) {
	summary := fmt.Sprintf("Action: %s", actionName)
	env, duplicate, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID:      sessionID,
		CLI:            toolID,
		Type:           "a2ui.action",
		BlockID:        "blk-u-" + runID,
		BlockKind:      sessionlog.BlockText,
		IdempotencyKey: idempotencyKey,
		Payload: map[string]string{
			"role":    "user",
			"content": summary,
			"context": contextJSON,
		},
	})
	if err != nil {
		return 0, false, err
	}
	if duplicate {
		return env.Seq, true, nil
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sessionID, &clefpb.StreamBlock{
		Id:        "blk-u-" + runID,
		SessionId: sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT,
		ToolId:    toolID,
		Content:   summary,
		Streaming: false,
		Meta: &clefpb.StreamBlockMeta{
			TurnId:         runID,
			EventSeq:       env.Seq,
			IdempotencyKey: idempotencyKey,
		},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	return env.Seq, false, nil
}

func formatA2uiActionPrompt(surfaceID, sourceComponentID, actionName, contextJSON string) string {
	return strings.Join([]string{
		"[A2UI Action]",
		"surfaceId: " + surfaceID,
		"sourceComponentId: " + sourceComponentID,
		"action: " + actionName,
		"context: " + contextJSON,
	}, "\n")
}

func (g *Gateway) emitA2uiSurfaceBlocks(sessionID, runID, toolID string, surfaces []parsedA2uiSurface) {
	now := time.Now().UTC().Format(time.RFC3339)
	for idx, surf := range surfaces {
		blockID := fmt.Sprintf("blk-a2ui-%s-%d", runID, idx)
		scrubbedNDJSON := g.scrubber.ScrubString(surf.NDJSON)
		inlineContent, attachmentURI := g.prepareA2uiBlockPayload(sessionID, scrubbedNDJSON)
		block := &clefpb.StreamBlock{
			Id:        blockID,
			SessionId: sessionID,
			Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
			Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_A2UI,
			ToolId:    toolID,
			Content:   inlineContent,
			Streaming: false,
			Meta: &clefpb.StreamBlockMeta{
				SurfaceId:       surf.SurfaceID,
				CatalogId:       surf.CatalogID,
				ProtocolVersion: surf.ProtocolVersion,
				AttachmentUri:   attachmentURI,
			},
			CreatedAt: now,
		}
		scrubbedBlock, ok := g.scrubber.ScrubProto(block).(*clefpb.StreamBlock)
		if !ok || scrubbedBlock == nil {
			scrubbedBlock = block
		}
		if g.cfg.Sessions != nil {
			if _, _, appendErr := g.cfg.Sessions.Append(sessionlog.AppendInput{
				SessionID: sessionID,
				CLI:       toolID,
				Type:      "item.completed",
				BlockID:   blockID,
				BlockKind: sessionlog.BlockA2UI,
				Payload: map[string]string{
					"content":         scrubbedBlock.GetContent(),
					"cli":             toolID,
					"surfaceId":       surf.SurfaceID,
					"catalogId":       surf.CatalogID,
					"protocolVersion": surf.ProtocolVersion,
					"attachmentUri":   attachmentURI,
				},
			}); appendErr != nil {
				slog.Debug("append a2ui surface failed", "sessionId", sessionID, "blockId", blockID, "err", appendErr)
			}
		}
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, sessionID, scrubbedBlock)
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sessionID, scrubbedBlock)
	}
}

func (g *Gateway) prepareA2uiBlockPayload(sessionID, scrubbedNDJSON string) (string, string) {
	if len(scrubbedNDJSON) <= sessionlog.MaxInlinePayloadBytes || g.cfg.Sessions == nil {
		return scrubbedNDJSON, ""
	}
	_, uri, err := g.cfg.Sessions.StoreAttachment(sessionID, []byte(scrubbedNDJSON))
	if err != nil {
		slog.Debug("offload a2ui surface failed", "sessionId", sessionID, "err", err)
		return scrubbedNDJSON, ""
	}
	return "", uri
}
