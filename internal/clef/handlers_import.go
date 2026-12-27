package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

func (g *Gateway) currentDiscoveryGrant() sandbox.DiscoveryGrant {
	if g.cfg.Policy == nil {
		return sandbox.DiscoveryGrant{}
	}
	grant, ok := g.cfg.Policy.DiscoveryGrant()
	if !ok {
		return sandbox.DiscoveryGrant{}
	}
	return grant
}

func (g *Gateway) opConfigImportPreview(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ConfigImportPreviewRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	return localenv.PreviewConfigImport(g.cfg.UserHome, g.cfg.SolirHome, in.GetSources(), g.currentDiscoveryGrant()), nil
}

func (g *Gateway) opConfigImportApply(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ConfigImportApplyRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	targetDir := ""
	if pid := strings.TrimSpace(in.GetTargetProjectId()); pid != "" {
		targetDir = g.resolveProjectDir(pid)
	}
	resp, err := localenv.ApplyConfigImport(
		g.cfg.UserHome,
		g.cfg.SolirHome,
		targetDir,
		in.GetCandidateIds(),
		g.currentDiscoveryGrant(),
	)
	if err != nil {
		return nil, err
	}
	if g.hooksEngine != nil {
		if items, cfgPath, reloadErr := g.hooksEngine.Reload(in.GetTargetProjectId(), g.resolveProjectDir(in.GetTargetProjectId())); reloadErr == nil {
			g.publishHooksSync(&clefpb.HooksListResponse{Hooks: items, ConfigPath: cfgPath})
		}
	}
	return resp, nil
}

var importedSessionsFileMu sync.Mutex

type importedSessionsManifest struct {
	Version int                              `json:"version"`
	Entries map[string]importedSessionRecord `json:"entries"`
}

type importedSessionRecord struct {
	CandidateID string `json:"candidateId"`
	Source      string `json:"source"`
	SessionID   string `json:"sessionId"`
	SourcePath  string `json:"sourcePath"`
	ImportedAt  string `json:"importedAt"`
}

func (g *Gateway) opSessionImportPreview(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if conn == nil || !isLocalIPCTransport(conn.peer.Transport) {
		return nil, fmt.Errorf("local native host transport required: %w", fs.ErrPermission)
	}
	var in clefpb.SessionImportPreviewRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	grant := g.currentDiscoveryGrant()
	if !grant.AllowsPathScan() || strings.TrimSpace(g.cfg.UserHome) == "" {
		return &clefpb.SessionImportPreviewResponse{DiscoveryGranted: false}, nil
	}
	importedIDs := loadImportedSessionIDSet(g.cfg.SolirHome)
	candidates, err := localenv.PreviewExternalSessions(g.cfg.UserHome, grant, in.GetSources(), importedIDs)
	if err != nil {
		return nil, err
	}
	pbCandidates := make([]*clefpb.ExternalSessionCandidate, 0, len(candidates))
	for _, cand := range candidates {
		pbCandidates = append(pbCandidates, &clefpb.ExternalSessionCandidate{
			Id:              cand.ID,
			Source:          cand.Source,
			Title:           g.scrubPluginText(cand.Title),
			SourcePath:      cand.SourcePath,
			ProjectCwd:      cand.ProjectCWD,
			MessageCount:    cand.MessageCount,
			Preview:         g.scrubPluginText(cand.Preview),
			UpdatedAtUnix:   cand.UpdatedAtUnix,
			AlreadyImported: cand.AlreadyImported,
		})
	}
	return &clefpb.SessionImportPreviewResponse{
		Candidates:       pbCandidates,
		DiscoveryGranted: true,
	}, nil
}

func (g *Gateway) opSessionImportApply(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	in, grant, err := g.parseSessionImportApplyPreconditions(conn, req)
	if err != nil {
		return nil, err
	}
	importedIDs, err := loadImportedSessionIDSetStrict(g.cfg.SolirHome)
	if err != nil {
		return nil, err
	}

	resp := &clefpb.SessionImportApplyResponse{}
	seenInBatch := make(map[string]bool, len(in.GetCandidateIds()))
	for _, rawID := range in.GetCandidateIds() {
		cid := strings.TrimSpace(rawID)
		if cid == "" {
			continue
		}
		if importedIDs[cid] || seenInBatch[cid] {
			resp.SkippedCount++
			continue
		}
		seenInBatch[cid] = true
		sessID, warnMsg, applyErr := g.importSingleExternalSession(ctx, grant, cid, in.GetTargetProjectId())
		if applyErr != nil {
			return nil, applyErr
		}
		if warnMsg != "" {
			resp.SkippedCount++
			resp.Warnings = append(resp.Warnings, warnMsg)
			continue
		}
		importedIDs[cid] = true
		resp.ImportedCount++
		resp.CreatedSessionIds = append(resp.CreatedSessionIds, sessID)
	}
	return resp, nil
}

func (g *Gateway) parseSessionImportApplyPreconditions(
	conn *peerConn,
	req *clefpb.RpcRequest,
) (*clefpb.SessionImportApplyRequest, sandbox.DiscoveryGrant, error) {
	if conn == nil || !isLocalIPCTransport(conn.peer.Transport) {
		return nil, sandbox.DiscoveryGrant{}, fmt.Errorf("local native host transport required: %w", fs.ErrPermission)
	}
	var in clefpb.SessionImportApplyRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, sandbox.DiscoveryGrant{}, err
		}
	}
	grant := g.currentDiscoveryGrant()
	if !grant.AllowsPathScan() {
		return nil, sandbox.DiscoveryGrant{}, errors.New("host discovery permission has not been granted")
	}
	if strings.TrimSpace(g.cfg.UserHome) == "" {
		return nil, sandbox.DiscoveryGrant{}, errors.New("user home directory is required to import external sessions")
	}
	if g.cfg.Sessions == nil {
		return nil, sandbox.DiscoveryGrant{}, errors.New("sessionlog unavailable")
	}
	return &in, grant, nil
}

func (g *Gateway) importSingleExternalSession(
	ctx context.Context,
	grant sandbox.DiscoveryGrant,
	candidateID, requestedProjectID string,
) (string, string, error) {
	cand, msgs, err := localenv.LoadExternalSessionMessages(g.cfg.UserHome, grant, candidateID, nil)
	if err != nil {
		return "", fmt.Sprintf("skip %s: %v", candidateID, err), nil
	}
	if len(msgs) == 0 {
		return "", fmt.Sprintf("skip %s: no importable messages", candidateID), nil
	}
	projectID := g.resolveImportTargetProjectID(requestedProjectID, cand.ProjectCWD)
	toolID := externalSourceToCLI(cand.Source)
	sess, err := g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		Title:     g.scrubPluginText(cand.Title),
		ProjectId: projectID,
		ToolId:    toolID,
	})
	if err != nil {
		return "", "", err
	}
	lastSeq, eventCount, err := g.appendImportedSessionMessages(sess, projectID, toolID, candidateID, msgs)
	if err != nil {
		return "", "", err
	}
	updated := g.finalizeImportedSessionMeta(sess.GetId(), lastSeq, eventCount)
	if err := saveImportedSessionEntry(g.cfg.SolirHome, importedSessionRecord{
		CandidateID: candidateID,
		Source:      cand.Source,
		SessionID:   sess.GetId(),
		SourcePath:  cand.SourcePath,
		ImportedAt:  time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return "", "", err
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sess.GetId(), updated)
	return sess.GetId(), "", nil
}

func (g *Gateway) appendImportedSessionMessages(
	sess *clefpb.Session,
	projectID, toolID, candidateID string,
	msgs []localenv.ImportedSessionMessage,
) (int64, int32, error) {
	var lastSeq int64
	for idx, msg := range msgs {
		evType, role := importedMessageTypeAndRole(msg.Role)
		payload := map[string]any{
			"role":    role,
			"content": g.scrubPluginText(msg.Content),
			"cli":     toolID,
		}
		if msg.TimestampUnix > 0 {
			payload["importedTimestampUnix"] = msg.TimestampUnix
		}
		env, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID:      sess.GetId(),
			Title:          sess.GetTitle(),
			ProjectID:      projectID,
			CLI:            toolID,
			Type:           evType,
			BlockID:        fmt.Sprintf("blk-imp-%s-%d", sess.GetId(), idx+1),
			BlockKind:      sessionlog.BlockText,
			IdempotencyKey: fmt.Sprintf("session-import:%s:%d", candidateID, idx),
			Payload:        payload,
		})
		if err != nil {
			return 0, 0, err
		}
		if env.Seq > lastSeq {
			lastSeq = env.Seq
		}
	}
	return lastSeq, clampInt32(len(msgs)), nil
}

func (g *Gateway) finalizeImportedSessionMeta(sessionID string, lastSeq int64, eventCount int32) *clefpb.Session {
	var updated *clefpb.Session
	g.stateMu.Lock()
	if orig, ok := g.sessionsMeta[sessionID]; ok {
		cloned := proto.CloneOf(orig)
		cloned.LastSeq = lastSeq
		cloned.EventCount = eventCount
		cloned.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sessionID] = cloned
		updated = proto.CloneOf(cloned)
	}
	g.stateMu.Unlock()
	g.savePersistedState()
	return updated
}

func (g *Gateway) resolveImportTargetProjectID(requestedProjectID, projectCWD string) string {
	if trimmed := strings.TrimSpace(requestedProjectID); trimmed != "" {
		return trimmed
	}
	targetPath := canonicalMatchPath(projectCWD)
	if targetPath == "" {
		return ""
	}
	g.stateMu.RLock()
	var matches []string
	for id, proj := range g.projectsMeta {
		if projectMatchesCWD(proj, targetPath) {
			matches = append(matches, id)
		}
	}
	g.stateMu.RUnlock()
	if len(matches) == 0 {
		return ""
	}
	slices.Sort(matches)
	return matches[0]
}

func projectMatchesCWD(proj *clefpb.Project, canonicalCWD string) bool {
	if proj == nil {
		return false
	}
	if canonicalMatchPath(proj.GetDir()) == canonicalCWD {
		return true
	}
	for _, dir := range proj.GetDirs() {
		if canonicalMatchPath(dir) == canonicalCWD {
			return true
		}
	}
	return false
}

func canonicalMatchPath(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(trimmed); err == nil {
		return filepath.Clean(resolved)
	}
	return filepath.Clean(trimmed)
}

func externalSourceToCLI(source string) string {
	switch strings.ToLower(strings.TrimSpace(source)) {
	case "claude":
		return "claude"
	case "codex":
		return "codex"
	case "antigravity", "agy":
		return "agy"
	default:
		return "claude"
	}
}

func importedMessageTypeAndRole(role string) (string, string) {
	if strings.EqualFold(strings.TrimSpace(role), "user") {
		return "chat.prompt", "user"
	}
	return "chat.assistant", "assistant"
}

func importedSessionsManifestPath(solirHome string) string {
	return filepath.Join(strings.TrimSpace(solirHome), "meta", "imported_sessions.json")
}

func loadImportedSessionIDSet(solirHome string) map[string]bool {
	ids, err := loadImportedSessionIDSetStrict(solirHome)
	if err != nil {
		return make(map[string]bool)
	}
	return ids
}

func loadImportedSessionIDSetStrict(solirHome string) (map[string]bool, error) {
	importedSessionsFileMu.Lock()
	defer importedSessionsFileMu.Unlock()
	manifest, err := readImportedSessionsManifestLocked(solirHome)
	if err != nil {
		return nil, err
	}
	out := make(map[string]bool, len(manifest.Entries))
	for id := range manifest.Entries {
		out[id] = true
	}
	return out, nil
}

func saveImportedSessionEntry(solirHome string, rec importedSessionRecord) error {
	if strings.TrimSpace(solirHome) == "" {
		return errors.New("solir home directory is required to persist imported sessions")
	}
	importedSessionsFileMu.Lock()
	defer importedSessionsFileMu.Unlock()
	manifest, err := readImportedSessionsManifestLocked(solirHome)
	if err != nil {
		return err
	}
	manifest.Entries[rec.CandidateID] = rec
	if err := statefile.WriteJSON(importedSessionsManifestPath(solirHome), manifest); err != nil {
		return fmt.Errorf("write imported sessions manifest: %w", err)
	}
	return nil
}

func readImportedSessionsManifestLocked(solirHome string) (importedSessionsManifest, error) {
	manifest := importedSessionsManifest{
		Version: 1,
		Entries: make(map[string]importedSessionRecord),
	}
	cleanHome := strings.TrimSpace(solirHome)
	if cleanHome == "" {
		return manifest, nil
	}
	raw, err := os.ReadFile(importedSessionsManifestPath(cleanHome))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return manifest, nil
		}
		return manifest, fmt.Errorf("read imported sessions manifest: %w", err)
	}
	if strings.TrimSpace(string(raw)) == "" {
		return manifest, nil
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return manifest, fmt.Errorf("parse imported sessions manifest: %w", err)
	}
	if manifest.Version == 0 {
		manifest.Version = 1
	}
	if manifest.Entries == nil {
		manifest.Entries = make(map[string]importedSessionRecord)
	}
	return manifest, nil
}
