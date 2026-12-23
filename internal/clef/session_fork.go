package clef

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) opSessionFork(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ForkSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	orig, err := g.activeSession(in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if orig.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		return nil, errors.New("local fork requires a local session")
	}
	if in.GetWorktreeMode() != "" && in.GetWorktreeMode() != "current" {
		return nil, errors.New("forked threads must choose their own baseline")
	}
	forkID := fmt.Sprintf("sess-%d", time.Now().UTC().UnixNano())
	forkTitle := orig.GetTitle() + " (Fork)"
	fork := &clefpb.Session{
		Id:               forkID,
		Title:            forkTitle,
		ProjectId:        orig.GetProjectId(),
		AgentProfileId:   orig.GetAgentProfileId(),
		SandboxProfileId: orig.GetSandboxProfileId(),
		ParentSessionId:  orig.GetId(),
		ToolId:           orig.GetToolId(),
		Model:            orig.GetModel(),
		Effort:           orig.GetEffort(),
		PermissionMode:   orig.GetPermissionMode(),
		UpdatedAt:        time.Now().UTC().Format(time.RFC3339),
	}
	err = g.copyForkHistory(fork, in.GetUpToSeq())
	if err == nil {
		err = g.registerSession(ctx, fork, in.GetWorktreeMode())
	}
	if err != nil {
		if in.GetUpToSeq() > 0 && g.cfg.Sessions != nil {
			err = errors.Join(err, g.cfg.Sessions.DeleteSessions([]string{forkID}))
		}
		return nil, err
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, forkID, fork)
	g.dispatchHook(ctx, orig.GetProjectId(), forkID, clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START, orig.GetToolId(), map[string]any{
		"title":           forkTitle,
		"toolId":          orig.GetToolId(),
		"parentSessionId": orig.GetId(),
		"forked":          true,
	})
	return fork, nil
}

func (g *Gateway) copyForkHistory(fork *clefpb.Session, limit int64) error {
	if limit == 0 {
		return nil
	}
	if limit < 0 || g.cfg.Sessions == nil {
		return errors.New("invalid fork history request")
	}
	events, err := g.cfg.Sessions.Replay(fork.GetParentSessionId(), 0)
	if err != nil {
		return err
	}
	sum, ok := g.cfg.Sessions.Summary(fork.GetParentSessionId())
	if !ok || sum.LastSeq < limit || len(events) == 0 {
		return errors.New("fork point is outside session history")
	}
	for _, ev := range events {
		if ev.Seq > limit {
			break
		}
		payload, err := g.forkPayload(ev, fork.GetId())
		if err != nil {
			return err
		}
		item, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: fork.GetId(), Title: fork.GetTitle(), ProjectID: fork.GetProjectId(), CLI: fork.GetToolId(),
			Type: ev.Type, BlockID: fmt.Sprintf("blk-%s-%d", fork.GetId(), ev.Seq), BlockKind: ev.BlockKind, Payload: payload,
		})
		if err != nil {
			return err
		}
		fork.LastSeq = item.Seq
		fork.Epoch = item.Epoch
		fork.EventCount++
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
