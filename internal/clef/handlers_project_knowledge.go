package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/projects"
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
	snap, err := g.projects.ReadProjectMemory(in.GetProjectId())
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
	snap, err := g.projects.WriteProjectMemory(in.GetProjectId(), in.GetContent(), in.GetExpectedRevision())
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
	items, err := g.projects.ListProjectArtifacts(projectID)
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
	data, rec, truncated, err := g.projects.ReadProjectArtifact(in.GetProjectId(), in.GetPath(), maxArtifactReadRPCBytes)
	if err != nil {
		return nil, err
	}
	content, _ := orchestration.ArtifactContent(data, rec.Text, g.scrubber.ScrubString)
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
	if err := g.projects.DeleteProjectArtifact(in.GetProjectId(), in.GetPath()); err != nil {
		return nil, err
	}
	g.broadcastProjectKnowledgeUpdated(in.GetProjectId())
	return g.listProjectArtifactsPB(in.GetProjectId())
}

func (g *Gateway) coordReadProjectMemory(projectID string) (mcp.ToolResult, error) {
	snap, err := g.projects.ReadProjectMemory(projectID)
	if err != nil {
		return mcp.ToolResult{}, err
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
	if g.isProjectMainChatSession(sess) {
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

func (g *Gateway) coordWriteProjectMemory(projectID, sessionID string, rawInput json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		Content string `json:"content"`
		Mode    string `json:"mode"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return mcp.ToolResult{}, fmt.Errorf("invalid memory write input: %w", err)
	}
	mode := strings.ToLower(strings.TrimSpace(in.Mode))
	if mode == "" {
		mode = "append"
	}
	var snap projects.ProjectMemorySnapshot
	var err error
	if mode == "replace" {
		snap, err = g.projects.WriteProjectMemory(projectID, in.Content, "")
	} else {
		label := g.resolveMemoryProducerLabel(projectID, sessionID)
		snap, err = g.projects.AppendProjectMemory(projectID, in.Content, label)
	}
	if err != nil {
		return mcp.ToolResult{}, err
	}
	g.recordSessionMemoryUpdate(sessionID)
	g.broadcastProjectKnowledgeUpdated(projectID)
	return jsonCoordinatorResult(map[string]any{
		"mode":       mode,
		"revision":   snap.Revision,
		"updated_at": snap.UpdatedAt,
	})
}

func (g *Gateway) opProjectInputs(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ProjectInputsRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	p := g.projectSnapshot(in.ProjectId)
	if p == nil || p.Archived || !g.localProjectThread(g.sessionSnapshot(p.MainSessionId)) {
		return nil, errors.New("local project required")
	}
	out, changed, err := orchestration.ProjectInputs(g.projects.Inputs(p.Id), &in, g.scrubber.ScrubString)
	if changed {
		g.broadcastProjectKnowledgeUpdated(p.Id)
	}
	return out, err
}

func (g *Gateway) coordProjectFiles(projectID, tool string, raw json.RawMessage) (mcp.ToolResult, error) {
	var in orchestration.ArtifactQuery
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &in); err != nil {
			return mcp.ToolResult{}, err
		}
	}
	if in.Scope == orchestration.InputScope {
		items, err := in.Inputs(g.projects.Inputs(projectID), tool, g.scrubber.ScrubString)
		if err != nil {
			return mcp.ToolResult{}, err
		}
		return jsonCoordinatorResult(items)
	}
	if tool == orchestration.ArtifactList {
		items, err := g.projects.ListProjectArtifacts(projectID)
		if err != nil {
			return mcp.ToolResult{}, err
		}
		return jsonCoordinatorResult(items)
	}
	data, rec, truncated, err := g.projects.ReadProjectArtifact(projectID, in.Path, maxArtifactReadRPCBytes)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	content, encoding := orchestration.ArtifactContent(data, rec.Text, g.scrubber.ScrubString)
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

func (g *Gateway) publishArtifactStreamBlock(sessionID, cli string, rec projects.ArtifactRecord) {
	if strings.TrimSpace(sessionID) == "" {
		return
	}
	item, block := orchestration.ArtifactPublication(sessionID, cli, rec.Path, rec.Title, rec.Size)
	if g.cfg.Sessions != nil {
		if _, _, err := g.cfg.Sessions.Append(item); err != nil {
			slog.Debug("append artifact block failed", "sessionId", sessionID, "err", err)
		}
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sessionID, block)
}

func (g *Gateway) coordWriteProjectArtifact(projectID, sessionID string, rawInput json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		Path     string `json:"path"`
		Scope    string `json:"scope"`
		Title    string `json:"title"`
		Content  string `json:"content"`
		Encoding string `json:"encoding"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return mcp.ToolResult{}, fmt.Errorf("invalid artifact write input: %w", err)
	}
	if in.Scope != "" && in.Scope != "artifacts" {
		return mcp.ToolResult{}, errors.New("project inputs are read only")
	}
	payload, err := orchestration.DecodeArtifactPayload(in.Content, in.Encoding)
	if err != nil {
		return mcp.ToolResult{}, fmt.Errorf("decode artifact content: %w", err)
	}
	producerTitle := "Main Coordinator"
	cli := ""
	if sess := g.sessionSnapshot(sessionID); sess != nil {
		cli = sess.GetToolId()
		if !g.isProjectMainChatSession(sess) {
			producerTitle = fallbackStr(sess.GetTitle(), sess.GetId())
		}
	}
	rec, err := g.projects.WriteProjectArtifact(projectID, in.Path, in.Title, sessionID, producerTitle, payload)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	g.recordSessionArtifact(sessionID, rec.Path)
	g.publishArtifactStreamBlock(sessionID, cli, rec)
	g.broadcastProjectKnowledgeUpdated(projectID)
	return jsonCoordinatorResult(rec)
}
