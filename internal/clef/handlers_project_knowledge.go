package clef

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const maxArtifactReadRPCBytes = 512 << 10

func artifactRecordToPB(rec projects.ArtifactRecord) *clefpb.ProjectArtifact {
	return &clefpb.ProjectArtifact{
		Path:             rec.Path,
		Title:            rec.Title,
		MediaType:        rec.MediaType,
		Size:             rec.Size,
		Revision:         rec.Revision,
		ProducerThreadId: rec.ProducerThreadID,
		ProducerTitle:    rec.ProducerTitle,
		UpdatedAt:        rec.UpdatedAt,
		Text:             rec.Text,
	}
}

func (g *Gateway) broadcastProjectKnowledgeUpdated(projectID string) {
	if proj := g.projectSnapshot(projectID); proj != nil {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE, clefpb.SyncDeltaOp_SYNC_DELTA_OP_PROJECT_UPDATED, "", proj)
	}
}

func (g *Gateway) opProjectMemoryGet(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ProjectMemoryRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.cfg.Projects == nil {
		return &clefpb.ProjectMemoryResponse{ProjectId: in.GetProjectId()}, nil
	}
	snap, err := g.cfg.Projects.ReadProjectMemory(in.GetProjectId())
	if err != nil {
		return nil, err
	}
	return &clefpb.ProjectMemoryResponse{
		ProjectId: in.GetProjectId(),
		Content:   g.scrubber.ScrubString(snap.Content),
		Revision:  snap.Revision,
		UpdatedAt: snap.UpdatedAt,
	}, nil
}

func (g *Gateway) opProjectMemorySet(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetProjectMemoryRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.cfg.Projects == nil {
		return nil, fmt.Errorf("projects manager unavailable")
	}
	snap, err := g.cfg.Projects.WriteProjectMemory(in.GetProjectId(), in.GetContent(), in.GetExpectedRevision())
	if err != nil {
		if errors.Is(err, projects.ErrRevisionConflict) {
			return nil, fmt.Errorf("project memory conflict: reload before saving")
		}
		return nil, err
	}
	g.broadcastProjectKnowledgeUpdated(in.GetProjectId())
	return &clefpb.ProjectMemoryResponse{
		ProjectId: in.GetProjectId(),
		Content:   g.scrubber.ScrubString(snap.Content),
		Revision:  snap.Revision,
		UpdatedAt: snap.UpdatedAt,
	}, nil
}

func (g *Gateway) listProjectArtifactsPB(projectID string) (*clefpb.ListProjectArtifactsResponse, error) {
	if g.cfg.Projects == nil {
		return &clefpb.ListProjectArtifactsResponse{ProjectId: projectID}, nil
	}
	items, err := g.cfg.Projects.ListProjectArtifacts(projectID)
	if err != nil {
		return nil, err
	}
	out := make([]*clefpb.ProjectArtifact, 0, len(items))
	for _, rec := range items {
		out = append(out, artifactRecordToPB(rec))
	}
	return &clefpb.ListProjectArtifactsResponse{
		ProjectId: projectID,
		Artifacts: out,
	}, nil
}

func (g *Gateway) opProjectArtifactsList(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ListProjectArtifactsRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.listProjectArtifactsPB(in.GetProjectId())
}

func (g *Gateway) opProjectArtifactRead(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ReadProjectArtifactRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.cfg.Projects == nil {
		return nil, fmt.Errorf("projects manager unavailable")
	}
	data, rec, truncated, err := g.cfg.Projects.ReadProjectArtifact(in.GetProjectId(), in.GetPath(), maxArtifactReadRPCBytes)
	if err != nil {
		return nil, err
	}
	content := ""
	if rec.Text {
		content = g.scrubber.ScrubString(string(data))
	} else {
		content = base64.StdEncoding.EncodeToString(data)
	}
	return &clefpb.ReadProjectArtifactResponse{
		ProjectId: in.GetProjectId(),
		Artifact:  artifactRecordToPB(rec),
		Content:   content,
		Truncated: truncated,
	}, nil
}

func (g *Gateway) opProjectArtifactDelete(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DeleteProjectArtifactRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.cfg.Projects == nil {
		return nil, fmt.Errorf("projects manager unavailable")
	}
	if err := g.cfg.Projects.DeleteProjectArtifact(in.GetProjectId(), in.GetPath()); err != nil {
		return nil, err
	}
	g.broadcastProjectKnowledgeUpdated(in.GetProjectId())
	return g.listProjectArtifactsPB(in.GetProjectId())
}

func projectKnowledgeToolsList() []piruntime.ToolDef {
	return []piruntime.ToolDef{
		{
			Name:        "project_memory_read",
			Label:       "Read Project Memory",
			Description: "Read the shared MEMORY.md notes persisted for this project.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			Name:        "project_memory_write",
			Label:       "Write Project Memory",
			Description: "Update the shared MEMORY.md for this project. Defaults to mode=\"append\" with automatic attribution.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"content"},
				"properties": map[string]any{
					"content": map[string]any{"type": "string", "description": "Note content to append or write"},
					"mode":    map[string]any{"type": "string", "enum": []string{"append", "replace"}, "description": "append (default) or replace"},
				},
			},
		},
		{
			Name:        "project_artifact_list",
			Label:       "List Project Artifacts",
			Description: "List deposited artifacts in workspace/artifacts/ for this project.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			Name:        "project_artifact_read",
			Label:       "Read Project Artifact",
			Description: "Read a deposited artifact from workspace/artifacts/ by relative path.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"path"},
				"properties": map[string]any{
					"path": map[string]any{"type": "string", "description": "Relative artifact path under workspace/artifacts/"},
				},
			},
		},
		{
			Name:        "project_artifact_write",
			Label:       "Write Project Artifact",
			Description: "Deposit a report, spec, HTML preview, CSV, or deliverable file into shared project workspace/artifacts/.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"path", "content"},
				"properties": map[string]any{
					"path":     map[string]any{"type": "string", "description": "Relative filename under artifacts/, e.g. reports/audit.md"},
					"title":    map[string]any{"type": "string", "description": "Human-readable artifact title"},
					"content":  map[string]any{"type": "string", "description": "UTF-8 text or base64 payload"},
					"encoding": map[string]any{"type": "string", "enum": []string{"utf8", "base64"}, "description": "Content encoding (default utf8)"},
				},
			},
		},
	}
}

func (g *Gateway) coordReadProjectMemory(projectID string) (piruntime.ToolResult, error) {
	if g.cfg.Projects == nil {
		return piruntime.ToolResult{}, fmt.Errorf("projects manager unavailable")
	}
	snap, err := g.cfg.Projects.ReadProjectMemory(projectID)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"content":    g.scrubber.ScrubString(snap.Content),
		"revision":   snap.Revision,
		"updated_at": snap.UpdatedAt,
	})
}

func (g *Gateway) resolveMemoryProducerLabel(projectID, sessionID string) string {
	sess := g.sessionSnapshot(sessionID)
	if sess == nil {
		return "Coordinator"
	}
	if isProjectMainChatSession(sess) {
		return "Main Coordinator"
	}
	title := strings.TrimSpace(sess.GetTitle())
	if title != "" {
		return fmt.Sprintf("Thread %s (%s)", title, sess.GetId())
	}
	if proj := g.projectSnapshot(projectID); proj != nil && strings.TrimSpace(proj.GetName()) != "" {
		return fmt.Sprintf("Thread (%s)", sess.GetId())
	}
	return sess.GetId()
}

func (g *Gateway) coordWriteProjectMemory(projectID, sessionID string, rawInput json.RawMessage) (piruntime.ToolResult, error) {
	if g.cfg.Projects == nil {
		return piruntime.ToolResult{}, fmt.Errorf("projects manager unavailable")
	}
	var in struct {
		Content string `json:"content"`
		Mode    string `json:"mode"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid memory write input: %w", err)
	}
	mode := strings.ToLower(strings.TrimSpace(in.Mode))
	if mode == "" {
		mode = "append"
	}
	var snap projects.ProjectMemorySnapshot
	var err error
	if mode == "replace" {
		snap, err = g.cfg.Projects.WriteProjectMemory(projectID, in.Content, "")
	} else {
		label := g.resolveMemoryProducerLabel(projectID, sessionID)
		snap, err = g.cfg.Projects.AppendProjectMemory(projectID, in.Content, label)
	}
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	g.recordSessionMemoryUpdate(sessionID)
	g.broadcastProjectKnowledgeUpdated(projectID)
	return jsonCoordinatorResult(map[string]any{
		"mode":       mode,
		"revision":   snap.Revision,
		"updated_at": snap.UpdatedAt,
	})
}

func (g *Gateway) coordListProjectArtifacts(projectID string) (piruntime.ToolResult, error) {
	if g.cfg.Projects == nil {
		return piruntime.ToolResult{}, fmt.Errorf("projects manager unavailable")
	}
	items, err := g.cfg.Projects.ListProjectArtifacts(projectID)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonCoordinatorResult(items)
}

func (g *Gateway) coordReadProjectArtifact(projectID string, rawInput json.RawMessage) (piruntime.ToolResult, error) {
	if g.cfg.Projects == nil {
		return piruntime.ToolResult{}, fmt.Errorf("projects manager unavailable")
	}
	var in struct {
		Path string `json:"path"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid artifact read input: %w", err)
	}
	data, rec, truncated, err := g.cfg.Projects.ReadProjectArtifact(projectID, in.Path, maxArtifactReadRPCBytes)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	content := ""
	encoding := "utf8"
	if rec.Text {
		content = g.scrubber.ScrubString(string(data))
	} else {
		content = base64.StdEncoding.EncodeToString(data)
		encoding = "base64"
	}
	return jsonCoordinatorResult(map[string]any{
		"path":               rec.Path,
		"title":              rec.Title,
		"media_type":         rec.MediaType,
		"size":               rec.Size,
		"encoding":           encoding,
		"truncated":          truncated,
		"producer_thread_id": rec.ProducerThreadID,
		"producer_title":     rec.ProducerTitle,
		"updated_at":         rec.UpdatedAt,
		"content":            content,
	})
}

func decodeArtifactPayload(content, encoding string) ([]byte, error) {
	enc := strings.ToLower(strings.TrimSpace(encoding))
	if enc == "base64" {
		return base64.StdEncoding.DecodeString(strings.TrimSpace(content))
	}
	return []byte(content), nil
}

func (g *Gateway) publishArtifactStreamBlock(sessionID, cli string, rec projects.ArtifactRecord) {
	if strings.TrimSpace(sessionID) == "" {
		return
	}
	blockID := fmt.Sprintf("blk-art-%d", time.Now().UTC().UnixNano())
	uri := "solir://artifact/" + rec.Path
	summary := fmt.Sprintf("Deposited project artifact %s (%d bytes)", rec.Path, rec.Size)
	if g.cfg.Sessions != nil {
		if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: sessionID,
			CLI:       cli,
			Type:      "item.completed",
			BlockID:   blockID,
			BlockKind: sessionlog.BlockArtifact,
			Payload: map[string]string{
				"role":          "assistant",
				"title":         rec.Title,
				"content":       summary,
				"filePath":      rec.Path,
				"attachmentUri": uri,
				"cli":           cli,
			},
		}); err != nil {
			slog.Debug("append artifact block failed", "sessionId", sessionID, "err", err)
		}
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sessionID, &clefpb.StreamBlock{
		Id:        blockID,
		SessionId: sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_ARTIFACT,
		Title:     rec.Title,
		Content:   summary,
		ToolId:    cli,
		Streaming: false,
		Meta: &clefpb.StreamBlockMeta{
			FilePath:      rec.Path,
			AttachmentUri: uri,
		},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
}

func (g *Gateway) coordWriteProjectArtifact(projectID, sessionID string, rawInput json.RawMessage) (piruntime.ToolResult, error) {
	if g.cfg.Projects == nil {
		return piruntime.ToolResult{}, fmt.Errorf("projects manager unavailable")
	}
	var in struct {
		Path     string `json:"path"`
		Title    string `json:"title"`
		Content  string `json:"content"`
		Encoding string `json:"encoding"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid artifact write input: %w", err)
	}
	payload, err := decodeArtifactPayload(in.Content, in.Encoding)
	if err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("decode artifact content: %w", err)
	}
	producerTitle := "Main Coordinator"
	cli := ""
	if sess := g.sessionSnapshot(sessionID); sess != nil {
		cli = sess.GetToolId()
		if !isProjectMainChatSession(sess) {
			producerTitle = fallbackStr(sess.GetTitle(), sess.GetId())
		}
	}
	rec, err := g.cfg.Projects.WriteProjectArtifact(projectID, in.Path, in.Title, sessionID, producerTitle, payload)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	g.recordSessionArtifact(sessionID, rec.Path)
	g.publishArtifactStreamBlock(sessionID, cli, rec)
	g.broadcastProjectKnowledgeUpdated(projectID)
	return jsonCoordinatorResult(rec)
}
