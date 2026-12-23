package clef

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) opSessionFork(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ForkSessionRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	orig, err := g.activeSession(in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if err := g.validateBranch(conn, orig, &in); err != nil {
		return nil, err
	}
	fork := newBranch(orig, &in, req.IdempotencyKey)
	if _, busy := g.admissions.LoadOrStore(fork.Id, struct{}{}); busy {
		return nil, errors.New("branch is being created")
	}
	defer g.admissions.Delete(fork.Id)
	if previous := g.sessionSnapshot(fork.Id); previous != nil {
		if previous.ParentSessionId != orig.Id || previous.Archived {
			return nil, historyChanged()
		}
		return previous, nil
	}
	prepare := g.prepareBranch
	if in.QueueItemId != "" {
		prepare = g.prepareQueuedBranch
	}
	if err := prepare(ctx, orig, fork, &in); err != nil {
		if g.cfg.Sessions != nil {
			err = errors.Join(err, g.cfg.Sessions.DeleteSessions([]string{fork.Id}))
		}
		return nil, err
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, fork.Id, fork)
	g.dispatchHook(ctx, orig.ProjectId, fork.Id, clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START, orig.ToolId, map[string]any{
		"title": fork.Title, "toolId": fork.ToolId, "parentSessionId": orig.Id, "forked": true,
	})
	return g.sessionSnapshot(fork.Id), nil
}

func (g *Gateway) validateBranch(conn *peerConn, orig *clefpb.Session, in *clefpb.ForkSessionRequest) error {
	if !g.localThread(orig) {
		return errors.New("local fork requires a local session")
	}
	if in.QueueItemId != "" && in.WorktreeMode != "side_chat" {
		return historyChanged()
	}
	if in.UpToSeq < 0 || in.UpToSeq == 0 && in.AnchorBlockId != "" {
		return historyChanged()
	}
	if in.ExpectedEpoch != 0 && orig.Epoch != in.ExpectedEpoch {
		return historyChanged()
	}
	return branchDestination(conn, orig, in.WorktreeMode)
}

func branchDestination(conn *peerConn, orig *clefpb.Session, mode string) error {
	switch mode {
	case "", "current":
		return nil
	case "linked", "new_worktree":
		if orig.ProjectId == "" {
			return errors.New("this action requires a local project")
		}
	case "side_chat":
		if orig.SideChat {
			return errors.New("open a side chat from the main conversation")
		}
	default:
		return errors.New("unknown branch destination")
	}
	if conn == nil || !localReviewPeer(conn.peer) {
		return nativeHostRequired("branching this workspace requires the local host")
	}
	return nil
}

func newBranch(orig *clefpb.Session, in *clefpb.ForkSessionRequest, key string) *clefpb.Session {
	id := fmt.Sprintf("sess-%d", time.Now().UTC().UnixNano())
	if key != "" {
		digest := sha256.Sum256(fmt.Appendf(nil, "%q/%d/%d", []string{orig.Id, key, in.WorktreeMode, in.AnchorBlockId, in.QueueItemId, in.QueueRunId, in.QueuePrompt}, in.UpToSeq, in.ExpectedEpoch))
		id = fmt.Sprintf("sess-%x", digest[:16])
	}
	title := orig.Title + " (Fork)"
	side := in.WorktreeMode == "side_chat"
	if side {
		title = "New Chat"
	}
	return &clefpb.Session{
		Id: id, Title: title, ProjectId: orig.ProjectId, AgentProfileId: orig.AgentProfileId, SandboxProfileId: orig.SandboxProfileId,
		ParentSessionId: orig.Id, ToolId: orig.ToolId, Model: orig.Model, Effort: orig.Effort, PermissionMode: orig.PermissionMode,
		SideChat: side, ParentSeq: in.UpToSeq, ParentEpoch: orig.Epoch, UpdatedAt: time.Now().UTC().Format(time.RFC3339),
	}
}

func (g *Gateway) prepareBranch(ctx context.Context, orig, fork *clefpb.Session, in *clefpb.ForkSessionRequest) error {
	mode := in.WorktreeMode
	if fork.SideChat {
		mode = "linked"
		if fork.ParentSeq == 0 {
			fork.ParentSeq = orig.LastSeq
		}
	}
	if fork.ParentSeq > 0 {
		if err := g.copyForkHistory(ctx, fork, in.AnchorBlockId); err != nil {
			return err
		}
		if g.sessionSnapshot(orig.Id).GetEpoch() != fork.ParentEpoch {
			return historyChanged()
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if mode == "linked" && orig.WorktreePath == "" && orig.WorktreeMode != "linked" {
		mode = "current"
	}
	if mode == "new_worktree" {
		mode = "branch_copy"
	}
	return g.registerSession(ctx, fork, mode)
}

func (g *Gateway) copyForkHistory(ctx context.Context, fork *clefpb.Session, anchor string) error {
	if g.cfg.Sessions == nil {
		return errors.New("session history unavailable")
	}
	point, err := g.cfg.Sessions.Branch(sessionlog.BranchRequest{SessionID: fork.ParentSessionId, Seq: fork.ParentSeq, Epoch: fork.ParentEpoch, Anchor: anchor, SideChat: fork.SideChat})
	if err != nil {
		return err
	}
	fork.ParentSeq = point.Seq
	origin := sessionlog.Origin{Tool: fork.ToolId, Receiver: g.receiver(&clefpb.SendPromptRequest{SessionId: fork.ParentSessionId, ToolId: fork.ToolId})}
	if point.Turn.Receiver != "" && point.Turn.Receiver != origin.Receiver {
		return errors.New("review the conversation destination before branching")
	}
	if point.Turn.Status == "done" {
		origin.Native = point.Turn.Native
	}
	if fork.SideChat {
		origin.Context = parentExcerpt(point.Events, origin)
		point.Events = nil
	} else if err := g.copyBranchEvents(ctx, fork, point.Events); err != nil {
		return err
	}
	target := sessionlog.SessionSummary{ID: fork.Id, Title: fork.Title, ProjectID: fork.ProjectId, CLI: fork.ToolId}
	sum, err := g.cfg.Sessions.CreateBranch(ctx, target, point, origin)
	if err != nil {
		return err
	}
	fork.LastSeq, fork.Epoch, fork.EventCount, fork.Revision = sum.LastSeq, sum.Epoch, clampInt32(sum.EventCount), sum.Revision()
	return nil
}

func parentExcerpt(events []sessionlog.EventEnvelope, origin sessionlog.Origin) string {
	tool, left := origin.Tool, 16*1024
	var parts []string
	for i := len(events) - 1; i >= 0 && left > 32; i-- {
		ev := events[i]
		if ev.BlockKind != sessionlog.BlockText {
			continue
		}
		blk := envelopeToStreamBlock(ev, tool)
		if blk.ToolId != tool {
			break
		}
		if src := ev.BranchSource(); src != nil && src.Receiver != "" && src.Receiver != origin.Receiver {
			break
		}
		if line, ok := formatSessionHistoryEntry(blk); ok {
			part := handoffExcerpt(line, left)
			parts = append(parts, part)
			left -= len(part) + 2
		}
		if ev.Run != nil && ev.Run.Reviewed != "" {
			if left > 32 {
				parts = append(parts, handoffExcerpt(ev.Run.Reviewed, left))
			}
			break
		}
	}
	slices.Reverse(parts)
	return strings.Join(parts, "\n\n")
}

func (g *Gateway) copyBranchEvents(ctx context.Context, fork *clefpb.Session, events []sessionlog.EventEnvelope) error {
	for i, ev := range events {
		if err := ctx.Err(); err != nil {
			return err
		}
		payload, err := g.forkPayload(ev, fork.Id)
		if err != nil {
			return err
		}
		events[i].Payload, err = json.Marshal(payload)
		if err != nil {
			return err
		}
	}
	return nil
}

func (g *Gateway) readAttachmentRef(owner, uri string) ([]byte, error) {
	_, path, err := g.cfg.Sessions.ResolveAttachmentURI(owner, uri)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(path)
}

func (g *Gateway) copyForkAttachment(owner, target, ref string) (string, error) {
	if !strings.HasPrefix(ref, "solir://attachments/") {
		return ref, nil
	}
	data, err := g.readAttachmentRef(owner, ref)
	if err != nil {
		return "", err
	}
	_, uri, err := g.cfg.Sessions.StoreAttachment(target, data)
	return uri, err
}

func (g *Gateway) forkPayload(ev sessionlog.EventEnvelope, target string) (map[string]any, error) {
	raw := ev.Payload
	if ev.AttachmentURI != "" {
		data, err := g.readAttachmentRef(ev.SessionID, ev.AttachmentURI)
		if err != nil {
			return nil, err
		}
		raw = data
	}
	var payload map[string]any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&payload); err != nil {
		return nil, err
	}
	if payload == nil {
		return nil, errors.New("missing event payload")
	}
	delete(payload, "checkpointId")
	delete(payload, "hasGitCheckpoint")
	delete(payload, "eventSeq")
	delete(payload, "approvalId")
	delete(payload, "idempotencyKey")
	if uri := payloadString(payload, "attachmentUri"); uri != "" {
		copied, err := g.copyForkAttachment(ev.SessionID, target, uri)
		if err != nil {
			return nil, err
		}
		payload["attachmentUri"] = copied
	}
	refs := payloadFiles(payload, "attachments")
	for i, ref := range refs {
		copied, err := g.copyForkAttachment(ev.SessionID, target, ref)
		if err != nil {
			return nil, err
		}
		refs[i] = copied
	}
	if len(refs) > 0 {
		payload["attachments"] = refs
	}
	return payload, nil
}
