package orchestration

import (
	"errors"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const threadNoticeType = "thread.notice"

type Notice struct {
	Session, ID, Tool, Text, Thread, Plugin string
	Failed                                  bool
}

func (n Notice) Append(log *sessionlog.Store, scrub func(string) string) (*clefpb.StreamBlock, error) {
	if n.Session == "" || n.ID == "" || strings.TrimSpace(n.Text) == "" || log == nil {
		return nil, errors.New("notice requires an available destination and a stable result")
	}
	text := scrub(n.Text)
	kind, payload := n.payload(text)
	block := "blk-notice-" + n.ID
	recorded, duplicate, err := log.Append(sessionlog.AppendInput{
		SessionID: n.Session, CLI: n.Tool, Type: kind, BlockID: block,
		BlockKind: sessionlog.BlockNotice, Payload: payload, IdempotencyKey: kind + "/" + n.ID,
	})
	if err != nil {
		return nil, err
	}
	if duplicate {
		return nil, nil
	}
	return &clefpb.StreamBlock{
		Id: block, SessionId: n.Session, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE, ToolId: n.Tool, Content: text,
		Meta: &clefpb.StreamBlockMeta{IsError: n.Failed}, CreatedAt: recorded.CreatedAt.UTC().Format(time.RFC3339),
	}, nil
}

func (n Notice) payload(text string) (string, map[string]string) {
	kind := threadNoticeType
	payload := map[string]string{"role": "system", "content": text}
	if n.Plugin != "" {
		payload["pluginId"] = n.Plugin
		kind = "plugin.notice"
	}
	if n.Failed {
		payload["isError"] = "true"
	}
	if n.Thread != "" {
		payload["threadId"] = n.Thread
	}
	return kind, payload
}

func (w Wake) HasNotice(log *sessionlog.Store, prefix string) bool {
	if log == nil || w.ID == "" {
		return false
	}
	event, ok := log.RecordedEvent(w.ParentSessionID, threadNoticeType+"/"+prefix+w.ID)
	return ok && !event.Restored && event.BlockKind == sessionlog.BlockNotice && event.Type == threadNoticeType && event.BlockID == "blk-notice-"+prefix+w.ID
}
