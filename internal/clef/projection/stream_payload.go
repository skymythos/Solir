package projection

import (
	"cmp"
	"math"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type BlockPayload map[string]any

func (payload BlockPayload) Text(key string) string {
	val, _ := payload[key].(string)
	return val
}

func (payload BlockPayload) number(key string) int64 {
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

func (payload BlockPayload) number32(key string) int32 {
	v := payload.number(key)
	if v > math.MaxInt32 {
		return math.MaxInt32
	}
	if v < math.MinInt32 {
		return math.MinInt32
	}
	return int32(v)
}

func (payload BlockPayload) flag(key string) bool {
	if b, ok := payload[key].(bool); ok {
		return b
	}
	if s, ok := payload[key].(string); ok {
		return strings.EqualFold(s, "true")
	}
	return false
}

func (payload BlockPayload) Files(key string) []string {
	raw, _ := payload[key].([]any)
	var refs []string
	for _, value := range raw {
		if ref, ok := value.(string); ok {
			refs = append(refs, ref)
		}
	}
	return refs
}

func (payload BlockPayload) Metadata(attachmentURI string) *clefpb.StreamBlockMeta {
	return &clefpb.StreamBlockMeta{
		PayloadOffloaded: attachmentURI != "" && payload.flag("offloaded"),
		AttachmentUri:    cmp.Or(attachmentURI, payload.Text("attachmentUri")),
		Attachments:      payload.Files("attachments"),
		AttachmentNames:  payload.Files("attachmentNames"),
		FilePath:         payload.Text("filePath"),
		Command:          payload.Text("command"),
		Cwd:              payload.Text("cwd"),
		TurnId:           payload.Text("turnId"),
		Phase:            payload.Text("phase"),
		ToolKind:         payload.Text("toolKind"),
		ToolStatus:       payload.Text("toolStatus"),
		Model:            payload.Text("model"),
		DurationMs:       payload.number("durationMs"),
		Added:            payload.number32("added"),
		Deleted:          payload.number32("deleted"),
		ExitCode:         payload.number32("exitCode"),
		HasExitCode:      payload.flag("hasExitCode"),
		IsError:          payload.flag("isError"),
		SurfaceId:        payload.Text("surfaceId"),
		CatalogId:        payload.Text("catalogId"),
		ProtocolVersion:  payload.Text("protocolVersion"),
		CheckpointId:     payload.Text("checkpointId"),
		EventSeq:         payload.number("eventSeq"),
		HasGitCheckpoint: payload.flag("hasGitCheckpoint"),
	}
}

func StreamBlockLogPayload(blk *clefpb.StreamBlock, cli string) map[string]any {
	payload := map[string]any{
		"content": blk.GetContent(),
		"cli":     cli,
	}
	if title := blk.GetTitle(); title != "" {
		payload["title"] = title
	}
	if blk.GetRole() == clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM {
		payload["role"] = "system"
	}
	meta := blk.GetMeta()
	if meta == nil {
		return payload
	}
	putNonEmpty(payload, "turnId", meta.GetTurnId())
	putNonEmpty(payload, "phase", meta.GetPhase())
	putNonEmpty(payload, "command", meta.GetCommand())
	putNonEmpty(payload, "cwd", meta.GetCwd())
	putNonEmpty(payload, "filePath", meta.GetFilePath())
	putNonEmpty(payload, "toolKind", meta.GetToolKind())
	putNonEmpty(payload, "toolStatus", meta.GetToolStatus())
	putNonEmpty(payload, "attachmentUri", meta.GetAttachmentUri())
	putNonEmpty(payload, "model", meta.GetModel())
	putNonEmpty(payload, "checkpointId", meta.GetCheckpointId())
	if meta.GetEventSeq() > 0 {
		payload["eventSeq"] = meta.GetEventSeq()
	}
	if meta.GetHasGitCheckpoint() {
		payload["hasGitCheckpoint"] = true
	}
	if meta.GetDurationMs() > 0 {
		payload["durationMs"] = meta.GetDurationMs()
	}
	if meta.GetAdded() > 0 {
		payload["added"] = meta.GetAdded()
	}
	if meta.GetDeleted() > 0 {
		payload["deleted"] = meta.GetDeleted()
	}
	if meta.GetHasExitCode() {
		payload["hasExitCode"] = true
		payload["exitCode"] = meta.GetExitCode()
	}
	if meta.GetIsError() {
		payload["isError"] = true
	}
	return payload
}

func putNonEmpty(m map[string]any, k, v string) {
	if v != "" {
		m[k] = v
	}
}
