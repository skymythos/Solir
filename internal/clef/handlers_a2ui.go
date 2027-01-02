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

	"github.com/SkyMythos-ai/skybot/internal/clef/a2ui"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func a2uiCoordinatorToolDef() mcp.ToolDef {
	return mcp.ToolDef{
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
		Annotations: mcp.ReadOnlyAnnotations(),
	}
}

func (g *Gateway) coordRenderA2uiSurface(sessionID string, rawInput json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		NDJSON   string          `json:"ndjson"`
		Messages json.RawMessage `json:"messages"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return mcp.ToolResult{}, fmt.Errorf("invalid ui_render_surface input: %w", err)
	}
	rawPayload := strings.TrimSpace(in.NDJSON)
	if rawPayload == "" && len(in.Messages) > 0 {
		rawPayload = strings.TrimSpace(string(in.Messages))
	}
	parsed, err := a2ui.ParseSurface(rawPayload)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	toolID, _, _, _ := g.resolveA2uiTurnContext(sessionID)
	runID := fmt.Sprintf("ui-%d", time.Now().UTC().UnixNano())
	g.emitA2uiSurfaceBlocks(sessionID, runID, toolID, []a2ui.Surface{parsed})
	return jsonCoordinatorResult(map[string]any{
		"ok":         true,
		"surface_id": parsed.SurfaceID,
		"catalog_id": parsed.CatalogID,
		"block_id":   fmt.Sprintf("blk-a2ui-%s-0", runID),
	})
}

func (g *Gateway) opSessionA2uiAction(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	in, err := a2ui.ParseAction(req.GetPayload())
	if err != nil {
		return nil, err
	}
	if _, err := g.activeSession(in.SessionID); err != nil {
		return nil, err
	}
	if previous, err := g.recordedReceipt(in.SessionID, req.GetIdempotencyKey(), "a2ui.action"); err != nil || previous != nil {
		return previous, err
	}
	if _, loaded := g.admissions.LoadOrStore(in.SessionID, struct{}{}); loaded {
		return nil, errors.New("another turn is being prepared")
	}
	defer g.admissions.Delete(in.SessionID)
	if g.turnInProgress(in.SessionID) {
		return nil, errors.New("stop the current execution before sending")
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

	result, duplicate, err := g.recordUserEvent(sessionlog.AppendInput{
		SessionID: in.SessionID, CLI: toolID, ProjectID: projectID,
		Type: "a2ui.action", BlockID: "blk-u-" + runID, BlockKind: sessionlog.BlockText, IdempotencyKey: req.GetIdempotencyKey(),
		Payload: map[string]string{"role": "user", "content": "Action: " + scrubbedAction, "context": scrubbedContext, "turnId": runID},
	})
	if err != nil || duplicate {
		return result, err
	}
	return result, g.submitSessionTurn(conn, runID, &clefpb.SendPromptRequest{
		SessionId: in.SessionID, ToolId: toolID, Model: model, Effort: effort,
		Prompt: actionPrompt, WorkspaceMode: "read",
	})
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
	sess := g.sessionSnapshot(sessionID)
	return fallbackStr(sess.GetToolId(), "claude"), sess.GetModel(), sess.GetEffort(), sess.GetProjectId()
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

func (g *Gateway) emitA2uiSurfaceBlocks(sessionID, runID, toolID string, surfaces []a2ui.Surface) {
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
