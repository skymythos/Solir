package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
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
	if text, _, ok := projection.ClaudeOutput(cli, "", trimmed); ok && text != "" {
		return text
	}
	return content
}

func buildEnvelopeBlockMeta(ev sessionlog.EventEnvelope, payload projection.BlockPayload) *clefpb.StreamBlockMeta {
	meta := payload.Metadata(ev.AttachmentURI)
	meta.ResponseCount = clampInt32(len(ev.Responses))
	meta.ResponseIndex = clampInt32(ev.ResponseIndex())
	meta.IdempotencyKey = ev.IdempotencyKey
	if meta.EventSeq <= 0 {
		meta.EventSeq = ev.Seq
	}
	if ev.Restored {
		meta.CheckpointId = ""
		meta.HasGitCheckpoint = false
	}
	return meta
}

func envelopeToStreamBlock(ev sessionlog.EventEnvelope, fallbackToolID string) *clefpb.StreamBlock {
	var payload projection.BlockPayload
	if len(ev.Payload) > 0 {
		if err := json.Unmarshal(ev.Payload, &payload); err != nil {
			payload = nil
		}
	}
	content := payload.Text("content")
	roleStr := payload.Text("role")
	title := payload.Text("title")
	toolID := payload.Text("cli")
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
