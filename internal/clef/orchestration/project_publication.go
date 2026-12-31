package orchestration

import (
	"encoding/base64"
	"fmt"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func ArtifactPublication(sessionID, cli, path, title string, size int64) (sessionlog.AppendInput, *clefpb.StreamBlock) {
	now := time.Now().UTC()
	block := &clefpb.StreamBlock{
		Id:        fmt.Sprintf("blk-art-%d", now.UnixNano()),
		SessionId: sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_ARTIFACT,
		Title:     title,
		Content:   fmt.Sprintf("Deposited project artifact %s (%d bytes)", path, size),
		ToolId:    cli,
		Meta:      &clefpb.StreamBlockMeta{FilePath: path, AttachmentUri: "solir://artifact/" + path},
		CreatedAt: now.Format(time.RFC3339),
	}
	return sessionlog.AppendInput{
		SessionID: sessionID, CLI: cli, Type: "item.completed",
		BlockID: block.Id, BlockKind: sessionlog.BlockArtifact,
		Payload: map[string]string{
			"role": "assistant", "title": title, "content": block.Content,
			"filePath": path, "attachmentUri": block.Meta.AttachmentUri, "cli": cli,
		},
	}, block
}

func ArtifactContent(data []byte, text bool, scrub func(string) string) (string, string) {
	if text {
		return scrub(string(data)), "utf8"
	}
	return base64.StdEncoding.EncodeToString(data), "base64"
}

func DecodeArtifactPayload(content, encoding string) ([]byte, error) {
	enc := strings.ToLower(strings.TrimSpace(encoding))
	if enc == "base64" {
		return base64.StdEncoding.DecodeString(strings.TrimSpace(content))
	}
	return []byte(content), nil
}
