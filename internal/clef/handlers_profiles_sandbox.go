package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) registerSandboxProfileHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_LIST] = g.opSandboxProfileList
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_UPSERT] = g.opSandboxProfileUpsert
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_DELETE] = g.opSandboxProfileDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_SET_ACTIVE] = g.opSandboxProfileSetActive
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_SET_FAILOVER] = g.opSandboxProfileSetFailover
}

func (g *Gateway) opSandboxProfileList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	if g.cfg.Policy == nil {
		return &clefpb.SandboxProfileListResponse{}, nil
	}
	return projection.SandboxProfiles(g.cfg.Policy.Snapshot()), nil
}

func (g *Gateway) opSandboxProfileUpsert(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "managing sandbox profiles requires local native host"); err != nil {
		return nil, err
	}
	if g.cfg.Policy == nil {
		return nil, errors.New("sandbox policy unavailable")
	}
	var in clefpb.SandboxProfileUpsertRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if _, err := g.cfg.Policy.UpsertProfile(sandbox.ProfileMeta{
		ID:        in.GetId(),
		Name:      in.GetName(),
		Priority:  int(in.GetPriority()),
		EmailHint: in.GetEmailHint(),
	}); err != nil {
		return nil, err
	}
	return g.publishSandboxSettingsUpdate(), nil
}

func (g *Gateway) opSandboxProfileDelete(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "deleting sandbox profiles requires local native host"); err != nil {
		return nil, err
	}
	if g.cfg.Policy == nil {
		return nil, errors.New("sandbox policy unavailable")
	}
	var in clefpb.SandboxProfileDeleteRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	id := strings.TrimSpace(in.GetId())
	if err := g.cfg.Policy.DeleteProfile(id); err != nil {
		return nil, err
	}
	g.removeSandboxProfileDir(id)
	g.reassignSessionsFromDeletedProfile(id)
	g.publishSandboxSettingsUpdate()
	return &clefpb.SandboxProfileDeleteResponse{
		Id:      id,
		Deleted: true,
	}, nil
}

func (g *Gateway) opSandboxProfileSetActive(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "switching sandbox profiles requires local native host"); err != nil {
		return nil, err
	}
	if g.cfg.Policy == nil {
		return nil, errors.New("sandbox policy unavailable")
	}
	var in clefpb.SandboxProfileSetActiveRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	profileID := strings.TrimSpace(in.GetProfileId())
	if _, ok := g.cfg.Policy.ProfileByID(profileID); !ok {
		return nil, fmt.Errorf("profile %q not found", profileID)
	}
	sessionID := strings.TrimSpace(in.GetSessionId())
	if sessionID == "" {
		return g.setDefaultSandboxProfile(profileID)
	}
	if _, busy := g.admissions.LoadOrStore(sessionID, struct{}{}); busy {
		return nil, errors.New("thread is being prepared")
	}
	defer g.admissions.Delete(sessionID)
	if g.turnInProgress(sessionID) {
		return nil, errors.New("finish the current run before switching accounts")
	}
	updated, ok := g.setSessionSandboxProfile(sessionID, profileID)
	if !ok {
		return nil, fmt.Errorf("session %q not found", sessionID)
	}
	g.resetProviderSession(sessionID)
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sessionID, updated)
	if in.GetResumeAfterSwitch() {
		if err := g.submitProfileResumeTurn(conn, updated); err != nil {
			return nil, err
		}
	}
	return projection.SandboxSettings(g.cfg.Policy.Snapshot(), g.cfg.UserHome), nil
}

func (g *Gateway) setDefaultSandboxProfile(profileID string) (*clefpb.SandboxSettings, error) {
	previous := g.activeSandboxProfileID()
	if err := g.cfg.Policy.SetActiveProfile(profileID); err != nil {
		return nil, err
	}
	if previous != profileID {
		g.stopPredictions()
	}
	return g.publishSandboxSettingsUpdate(), nil
}

func (g *Gateway) opSandboxProfileSetFailover(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "configuring sandbox failover requires local native host"); err != nil {
		return nil, err
	}
	if g.cfg.Policy == nil {
		return nil, errors.New("sandbox policy unavailable")
	}
	var in clefpb.SandboxProfileSetFailoverRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if err := g.cfg.Policy.SetFailoverPolicy(
		in.GetToolId(),
		in.GetAutoSwitch(),
		in.GetFailoverProfileIds(),
		int(in.GetDefaultCooldownSeconds()),
	); err != nil {
		return nil, err
	}
	return g.publishSandboxSettingsUpdate(), nil
}

func (g *Gateway) publishSandboxSettingsUpdate() *clefpb.SandboxSettings {
	out := projection.SandboxSettings(g.cfg.Policy.Snapshot(), g.cfg.UserHome)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SANDBOX, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SANDBOX_UPDATED, "", out)
	return out
}

func (g *Gateway) removeSandboxProfileDir(profileID string) {
	layout, err := g.cfg.Policy.Layout()
	if err != nil || layout == nil {
		slog.Debug("resolve sandbox layout for profile removal failed", "profileId", profileID, "err", err)
		return
	}
	if rmErr := layout.RemoveProfile(profileID); rmErr != nil {
		slog.Warn("remove sandbox profile directory failed", "profileId", profileID, "err", rmErr)
	}
}

func (g *Gateway) reassignSessionsFromDeletedProfile(deletedID string) {
	nowStr := time.Now().UTC().Format(time.RFC3339)
	var updated []*clefpb.Session
	g.stateMu.Lock()
	for sid, sess := range g.sessionsMeta {
		if sess == nil || strings.TrimSpace(sess.GetSandboxProfileId()) != deletedID {
			continue
		}
		cp := proto.CloneOf(sess)
		cp.SandboxProfileId = "default"
		cp.UpdatedAt = nowStr
		g.sessionsMeta[sid] = cp
		updated = append(updated, cp)
	}
	g.stateMu.Unlock()
	if len(updated) == 0 {
		return
	}
	for _, sess := range updated {
		g.dropRuntimeSession(sess.GetId())
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sess.GetId(), sess)
	}
	g.savePersistedState()
}

func (g *Gateway) activeSandboxProfileID() string {
	if g.cfg.Policy == nil {
		return "default"
	}
	return fallbackStr(g.cfg.Policy.Snapshot().ActiveProfileID, "default")
}

func (g *Gateway) resolveSessionSandboxProfileID(sessionID string, snap sandbox.PersistedPolicy) string {
	fallback := fallbackStr(snap.ActiveProfileID, "default")
	sess := g.sessionSnapshot(sessionID)
	if sess == nil {
		return fallback
	}
	pid := strings.TrimSpace(sess.GetSandboxProfileId())
	if pid == "" {
		return fallback
	}
	if len(snap.Profiles) > 0 && !policyHasProfile(snap.Profiles, pid) {
		return fallback
	}
	return pid
}

func policyHasProfile(profiles []sandbox.ProfileMeta, target string) bool {
	for _, p := range profiles {
		if p.ID == target {
			return true
		}
	}
	return false
}

func (g *Gateway) setSessionSandboxProfile(sessionID, profileID string) (*clefpb.Session, bool) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return nil, false
	}
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sid]
	if !ok || orig == nil {
		g.stateMu.Unlock()
		return nil, false
	}
	updated := proto.CloneOf(orig)
	updated.SandboxProfileId = profileID
	updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	g.sessionsMeta[sid] = updated
	g.stateMu.Unlock()
	return updated, true
}

func (g *Gateway) lastSessionUserPrompt(sessionID string) string {
	if g.cfg.Sessions == nil || strings.TrimSpace(sessionID) == "" {
		return ""
	}
	events, err := g.cfg.Sessions.Replay(sessionID, 0)
	if err != nil || len(events) == 0 {
		return ""
	}
	for _, ev := range slices.Backward(events) {
		if prompt, ok := extractUserPromptFromEvent(ev); ok {
			return prompt
		}
	}
	return ""
}

func extractUserPromptFromEvent(ev sessionlog.EventEnvelope) (string, bool) {
	var payload map[string]any
	if len(ev.Payload) > 0 {
		if err := json.Unmarshal(ev.Payload, &payload); err != nil {
			return "", false
		}
	}
	if ev.Type != "chat.prompt" && payloadString(payload, "role") != "user" {
		return "", false
	}
	prompt := strings.TrimSpace(payloadString(payload, "content"))
	return prompt, prompt != ""
}

func (g *Gateway) submitProfileResumeTurn(conn *peerConn, sess *clefpb.Session) error {
	sid := sess.GetId()
	prompt := g.lastSessionUserPrompt(sid)
	if prompt == "" {
		return nil
	}
	toolID := fallbackStr(sess.GetToolId(), "claude")
	model, effort := sess.GetModel(), sess.GetEffort()
	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())
	resumeReq := &clefpb.SendPromptRequest{WorkspaceMode: "read",
		SessionId: sid,
		ToolId:    toolID,
		Model:     model,
		Effort:    effort,
		Prompt:    prompt,
	}
	return g.submitSessionTurn(conn, runID, resumeReq)
}

func (g *Gateway) resetProviderSession(sessionID string) {
	if g.adapters != nil {
		g.dropRuntimeSession(sessionID)
		g.runStateMu.Lock()
		a := g.sessionActivity[sessionID]
		a.nativeScope = [32]byte{}
		g.sessionActivity[sessionID] = a
		g.runStateMu.Unlock()
	}
}
