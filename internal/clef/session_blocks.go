package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
	"math"
	"strings"
	"time"
)

const (
	maxAttachmentUploadBytes = 10 * 1024 * 1024
	defaultLoadBlocksLimit   = 50
	maxLoadBlocksLimit       = 200
)

func (g *Gateway) opSessionUploadAttachment(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.UploadAttachmentRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if len(in.GetContent()) == 0 {
		return nil, errors.New("attachment content is required")
	}
	if len(in.GetContent()) > maxAttachmentUploadBytes {
		return nil, fmt.Errorf("attachment exceeds max size of %d bytes", maxAttachmentUploadBytes)
	}
	if g.cfg.Sessions == nil {
		return nil, errors.New("sessionlog unavailable")
	}
	sess, err := g.activeSession(in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if sess.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		return nil, errors.New("remote sessions do not support local attachments")
	}
	digest, uri, err := g.cfg.Sessions.StoreAttachment(sess.GetId(), in.GetContent())
	if err != nil {
		return nil, err
	}
	return &clefpb.UploadAttachmentResponse{
		Path:      uri,
		Sha256:    digest,
		SizeBytes: uint64(len(in.GetContent())),
	}, nil
}

func sessionPageLimit(requested int32) int {
	if requested <= 0 {
		return defaultLoadBlocksLimit
	}
	return min(int(requested), maxLoadBlocksLimit)
}

func (g *Gateway) opSessionLoadBlocks(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.LoadSessionBlocksRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForSession(in.GetSessionId()); hostID != "" {
		var out clefpb.LoadSessionBlocksResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &in, &out); err != nil {
			return nil, err
		}
		return &out, nil
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	if sess, ok := g.isRemoteSession(sid); ok {
		return g.loadRemoteSessionBlocks(ctx, sess, &in)
	}
	limit := sessionPageLimit(in.GetLimit())
	if g.cfg.Sessions == nil {
		return &clefpb.LoadSessionBlocksResponse{SessionId: sid}, nil
	}
	events, sum, err := g.cfg.Sessions.Page(sid, in.GetBeforeSeq(), in.GetExpectedEpoch(), limit+1)
	if errors.Is(err, sessionlog.ErrHistoryChanged) {
		return nil, historyChanged()
	}
	if err != nil {
		return nil, err
	}
	page := paginateSessionEvents(sid, events, in.GetBeforeSeq(), limit, g.sessionToolFallback(sid))
	if sum.ID != "" {
		page.Epoch, page.Revision, page.LatestSeq = sum.Epoch, sum.Revision(), sum.LastSeq
	}
	g.bindBranchSources(page)
	if in.ResourcesOnly {
		page.Blocks = resourceBlocks(page.Blocks)
	}
	return page, nil
}

func (g *Gateway) bindBranchSources(page *clefpb.LoadSessionBlocksResponse) {
	for _, block := range page.Blocks {
		run := block.GetMeta().GetTurnId()
		if run == "" {
			continue
		}
		if source, ok := g.cfg.Sessions.InheritedTurn(page.SessionId, run); ok {
			block.Meta.SourceSessionId = source.SessionID
		}
	}
}

func (g *Gateway) sessionToolFallback(sid string) string {
	if sess := g.sessionSnapshot(sid); sess != nil {
		return sess.GetToolId()
	}
	return ""
}

type sequencedBlock struct {
	seq   int64
	block *clefpb.StreamBlock
}

func paginateSessionEvents(sid string, events []sessionlog.EventEnvelope, beforeSeq int64, limit int, fallbackToolID string) *clefpb.LoadSessionBlocksResponse {
	var latestSeq int64
	filtered := make([]sequencedBlock, 0, len(events))
	for _, ev := range events {
		if ev.Seq > latestSeq {
			latestSeq = ev.Seq
		}
		if beforeSeq > 0 && ev.Seq >= beforeSeq {
			continue
		}
		blk := envelopeToStreamBlock(ev, fallbackToolID)
		filtered = append(filtered, sequencedBlock{seq: ev.Seq, block: blk})
	}
	hasMore := len(filtered) > limit
	start := 0
	if hasMore {
		start = len(filtered) - limit
	}
	page := filtered[start:]
	blocks := make([]*clefpb.StreamBlock, 0, len(page))
	for _, item := range page {
		blocks = append(blocks, item.block)
	}
	var nextBefore int64
	if hasMore && len(page) > 0 {
		nextBefore = page[0].seq
	}
	return &clefpb.LoadSessionBlocksResponse{
		SessionId:     sid,
		Blocks:        blocks,
		NextBeforeSeq: nextBefore,
		HasMore:       hasMore,
		LatestSeq:     latestSeq,
	}
}

func resolveEnvelopeRole(roleStr, evType string) clefpb.StreamBlockRole {
	if roleStr == "user" || evType == "chat.prompt" {
		return clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER
	}
	if roleStr == "system" {
		return clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM
	}
	return clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT
}

func unwrapPersistedAssistantContent(role clefpb.StreamBlockRole, kind sessionlog.StreamBlockKind, toolID, content string) string {
	if role != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT || kind != sessionlog.BlockText {
		return content
	}
	trimmed := strings.TrimSpace(content)
	if !strings.HasPrefix(trimmed, "{") {
		return content
	}
	cli := fallbackStr(toolID, "agy")
	if parsed, ok := parseClaudeStyleJSON(cli, "", trimmed); ok && parsed.Text != "" {
		return parsed.Text
	}
	return content
}

func payloadString(payload map[string]any, key string) string {
	val, _ := payload[key].(string)
	return val
}

func payloadInt64(payload map[string]any, key string) int64 {
	raw, ok := payload[key]
	if !ok {
		return 0
	}
	switch v := raw.(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	default:
		return 0
	}
}

func payloadInt32(payload map[string]any, key string) int32 {
	v := payloadInt64(payload, key)
	if v > math.MaxInt32 {
		return math.MaxInt32
	}
	if v < math.MinInt32 {
		return math.MinInt32
	}
	return int32(v)
}

func payloadBool(payload map[string]any, key string) bool {
	if b, ok := payload[key].(bool); ok {
		return b
	}
	if s, ok := payload[key].(string); ok {
		return strings.EqualFold(s, "true")
	}
	return false
}

func payloadFiles(payload map[string]any, key string) []string {
	raw, _ := payload[key].([]any)
	var refs []string
	for _, value := range raw {
		if ref, ok := value.(string); ok {
			refs = append(refs, ref)
		}
	}
	return refs
}

func buildEnvelopeBlockMeta(ev sessionlog.EventEnvelope, payload map[string]any) *clefpb.StreamBlockMeta {
	attachmentURI := ev.AttachmentURI
	if attachmentURI == "" {
		attachmentURI = payloadString(payload, "attachmentUri")
	}
	eventSeq := payloadInt64(payload, "eventSeq")
	if eventSeq <= 0 {
		eventSeq = ev.Seq
	}
	meta := &clefpb.StreamBlockMeta{
		PayloadOffloaded: ev.AttachmentURI != "" && payloadBool(payload, "offloaded"),
		ResponseCount:    clampInt32(len(ev.Responses)),
		ResponseIndex:    clampInt32(ev.ResponseIndex()),
		AttachmentUri:    attachmentURI,
		Attachments:      payloadFiles(payload, "attachments"),
		AttachmentNames:  payloadFiles(payload, "attachmentNames"),
		FilePath:         payloadString(payload, "filePath"),
		Command:          payloadString(payload, "command"),
		Cwd:              payloadString(payload, "cwd"),
		TurnId:           payloadString(payload, "turnId"),
		Phase:            payloadString(payload, "phase"),
		ToolKind:         payloadString(payload, "toolKind"),
		ToolStatus:       payloadString(payload, "toolStatus"),
		Model:            payloadString(payload, "model"),
		DurationMs:       payloadInt64(payload, "durationMs"),
		Added:            payloadInt32(payload, "added"),
		Deleted:          payloadInt32(payload, "deleted"),
		ExitCode:         payloadInt32(payload, "exitCode"),
		HasExitCode:      payloadBool(payload, "hasExitCode"),
		IsError:          payloadBool(payload, "isError"),
		SurfaceId:        payloadString(payload, "surfaceId"),
		CatalogId:        payloadString(payload, "catalogId"),
		ProtocolVersion:  payloadString(payload, "protocolVersion"),
		CheckpointId:     payloadString(payload, "checkpointId"),
		EventSeq:         eventSeq,
		HasGitCheckpoint: payloadBool(payload, "hasGitCheckpoint"),
		IdempotencyKey:   ev.IdempotencyKey,
	}
	if ev.Restored {
		meta.CheckpointId = ""
		meta.HasGitCheckpoint = false
	}
	return meta
}

func envelopeToStreamBlock(ev sessionlog.EventEnvelope, fallbackToolID string) *clefpb.StreamBlock {
	var payload map[string]any
	if len(ev.Payload) > 0 {
		if err := json.Unmarshal(ev.Payload, &payload); err != nil {
			payload = nil
		}
	}
	content, _ := payload["content"].(string)
	roleStr, _ := payload["role"].(string)
	title, _ := payload["title"].(string)
	toolID, _ := payload["cli"].(string)
	if toolID == "" {
		toolID = fallbackToolID
	}
	role := resolveEnvelopeRole(roleStr, ev.Type)
	content = unwrapPersistedAssistantContent(role, ev.BlockKind, toolID, content)
	id := ev.BlockID
	if id == "" {
		id = fmt.Sprintf("blk-%s-%d", ev.SessionID, ev.Seq)
	}
	return &clefpb.StreamBlock{
		Id:        id,
		SessionId: ev.SessionID,
		Role:      role,
		Kind:      sessionBlockKindToPB(ev.BlockKind),
		ToolId:    toolID,
		Title:     title,
		Content:   content,
		Streaming: false,
		Meta:      buildEnvelopeBlockMeta(ev, payload),
		CreatedAt: ev.CreatedAt.UTC().Format(time.RFC3339),
	}
}

func sessionBlockKindToPB(k sessionlog.StreamBlockKind) clefpb.StreamBlockKind {
	switch k {
	case sessionlog.BlockThinking:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING
	case sessionlog.BlockToolCall:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL
	case sessionlog.BlockDiff:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF
	case sessionlog.BlockApproval:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_APPROVAL
	case sessionlog.BlockArtifact:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_ARTIFACT
	case sessionlog.BlockNotice:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE
	case sessionlog.BlockA2UI:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_A2UI
	default:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT
	}
}
