package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/computeruse"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const (
	maxAttachmentUploadBytes = 10 * 1024 * 1024
	defaultLoadBlocksLimit   = 50
	maxLoadBlocksLimit       = 200
)

func (g *Gateway) registerAllHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP] = g.opBootstrap
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_CREATE] = g.opSessionCreate
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_DELETE] = g.opSessionDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_SEND] = g.opSessionSend
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_STOP] = g.opSessionStop
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_FORK] = g.opSessionFork
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED] = g.opSessionSetArchived
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_UPLOAD_ATTACHMENT] = g.opSessionUploadAttachment
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS] = g.opSessionLoadBlocks

	g.registerSandboxAndToolHandlers()
	g.registerWorkspaceHandlers()
	g.registerWorktreeHandlers()
	g.registerMaasHandlers()
	g.registerPTYHandlers()
}

func (g *Gateway) opBootstrap(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	return g.buildBootstrap()
}

func (g *Gateway) buildBootstrap() (*clefpb.BootstrapResponse, error) {
	mode, locale, prefSeq, sessions, profiles, approvals, tabs, activeTabID, layoutMode := g.snapshotBootstrapMeta()
	sbPB, skillsPB, mcpsPB := g.buildBootstrapSandboxAndDiscovery()
	rawTools, toolEntries := g.snapshotBootstrapTools()
	daemonPub, epoch, topicSeqs := g.snapshotBootstrapRuntime()

	return &clefpb.BootstrapResponse{
		DaemonEpoch:        epoch,
		DaemonPublicKeyHex: daemonPub,
		PermissionMode:     mode,
		Locale:             &clefpb.LocaleSettings{Locale: locale, PrefSeq: prefSeq},
		Sandbox:            sbPB,
		P2P: &clefpb.P2PStatus{
			Product: "Solir", Architecture: "Stave x Clef", Transport: "unix-socket / iroh-pqc",
			Mode: "local-first", PqcHandshake: "X25519+ML-KEM-1024", PqcUpdater: "TUF+Ed25519+ML-DSA-87",
		},
		Projects:             g.listProjectsPB(),
		Sessions:             sessions,
		Profiles:             profiles,
		Tools:                toolEntries,
		Approvals:            approvals,
		Clis:                 g.buildBootstrapCLIs(rawTools),
		Skills:               skillsPB,
		McpServers:           mcpsPB,
		Maas:                 g.maasStatePB(),
		WorkspaceTabs:        tabs,
		ActiveWorkspaceTabId: activeTabID,
		TopicSeqs:            topicSeqs,
		WorkspaceLayoutMode:  layoutMode,
	}, nil
}

func (g *Gateway) snapshotBootstrapMeta() (
	mode clefpb.PermissionMode,
	locale string,
	prefSeq int64,
	sessions []*clefpb.Session,
	profiles []*clefpb.AgentProfile,
	approvals []*clefpb.ApprovalRecord,
	tabs []*clefpb.WorkspaceTab,
	activeTabID string,
	layoutMode string,
) {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	mode = g.permissionMode
	locale = g.locale
	prefSeq = g.localePrefSeq
	sessions = make([]*clefpb.Session, 0, len(g.sessionsMeta))
	for _, s := range g.sessionsMeta {
		sessions = append(sessions, s)
	}
	profiles = make([]*clefpb.AgentProfile, 0, len(g.profiles))
	for _, p := range g.profiles {
		profiles = append(profiles, p)
	}
	approvals = make([]*clefpb.ApprovalRecord, 0, len(g.approvals))
	for _, a := range g.approvals {
		approvals = append(approvals, a)
	}
	tabs = make([]*clefpb.WorkspaceTab, 0, len(g.workspaceTabs))
	for _, t := range g.workspaceTabs {
		tabs = append(tabs, proto.Clone(t).(*clefpb.WorkspaceTab))
	}
	activeTabID = g.activeWorkspaceTabID
	layoutMode = normalizeWorkspaceLayoutMode(g.workspaceLayoutMode)
	return
}

func (g *Gateway) buildBootstrapSandboxAndDiscovery() (
	*clefpb.SandboxSettings,
	[]*clefpb.SkillInfo,
	[]*clefpb.McpServerInfo,
) {
	if g.cfg.Policy == nil {
		return nil, nil, nil
	}
	sbPB := sandboxPolicyToPB(g.cfg.Policy.Snapshot(), g.cfg.UserHome)
	grant, ok := g.cfg.Policy.DiscoveryGrant()
	if !ok {
		return sbPB, nil, nil
	}
	return sbPB, buildBootstrapSkills(g.cfg.UserHome, grant), buildBootstrapMCPs(g.cfg.UserHome, grant)
}

func (g *Gateway) snapshotBootstrapTools() ([]tools.ToolEntry, []*clefpb.ToolEntry) {
	if g.cfg.Tools == nil {
		return nil, nil
	}
	listed := g.cfg.Tools.List()
	return listed.Tools, toolListToPB(listed).GetTools()
}

func (g *Gateway) snapshotBootstrapRuntime() (string, int64, map[int32]int64) {
	daemonPub := ""
	if g.cfg.Trust != nil {
		daemonPub = g.cfg.Trust.DaemonPublicKeyHex()
	}
	var epoch int64
	var topicSeqs map[int32]int64
	if g.cfg.Bus != nil {
		epoch = g.cfg.Bus.PublicationEpoch()
		topicSeqs = g.cfg.Bus.TopicSeqSnapshot()
	}
	return daemonPub, epoch, topicSeqs
}

func (g *Gateway) opSessionCreate(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.CreateSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	id := fmt.Sprintf("sess-%d", time.Now().UTC().UnixNano())
	title := fallbackStr(in.GetTitle(), "New Session")
	toolID := fallbackStr(in.GetToolId(), "claude")
	sess := &clefpb.Session{
		Id:               id,
		Title:            title,
		ProjectId:        in.GetProjectId(),
		AgentProfileId:   in.GetAgentProfileId(),
		SandboxProfileId: fallbackStr(in.GetSandboxProfileId(), "default"),
		ParentSessionId:  in.GetParentSessionId(),
		ToolId:           toolID,
		PermissionMode:   g.currentPermissionMode(),
		UpdatedAt:        time.Now().UTC().Format(time.RFC3339),
	}
	g.stateMu.Lock()
	g.sessionsMeta[id] = sess
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, id, sess)
	return sess, nil
}

func (g *Gateway) opSessionDelete(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DeleteSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	g.cfg.Loop.StopSession(sid)
	g.stateMu.Lock()
	delete(g.sessionsMeta, sid)
	g.stateMu.Unlock()
	g.savePersistedState()
	if g.cfg.Policy != nil {
		if layout, err := g.cfg.Policy.Layout(); err == nil {
			if rmErr := layout.RemoveSession(sid); rmErr != nil {
				slog.Debug("remove session dirs failed", "sessionId", sid, "err", rmErr)
			}
		}
	}
	if g.cfg.Sessions != nil {
		if rmErr := g.cfg.Sessions.DeleteSession(sid); rmErr != nil {
			slog.Debug("delete sessionlog skipped", "sessionId", sid, "err", rmErr)
		}
	}
	return &clefpb.Session{Id: sid}, nil
}

func (g *Gateway) opSessionSetArchived(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetSessionArchivedRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, fmt.Errorf("session_id is required")
	}
	g.stateMu.Lock()
	sess, ok := g.sessionsMeta[sid]
	if ok {
		sess.Archived = in.GetArchived()
		sess.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	g.stateMu.Unlock()
	if !ok {
		return nil, fmt.Errorf("session %q not found", sid)
	}
	g.savePersistedState()
	if g.cfg.Sessions != nil {
		if archErr := persistSessionArchivedIfExists(g.cfg.Sessions, sid, in.GetArchived()); archErr != nil {
			slog.Debug("persist session archived skipped", "sessionId", sid, "err", archErr)
		}
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, sess)
	return sess, nil
}

func persistSessionArchivedIfExists(store *sessionlog.Store, sid string, archived bool) error {
	_, err := store.SetSessionArchived(sid, archived)
	return err
}

func (g *Gateway) opSessionStop(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.StopSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	g.cfg.Loop.StopSession(in.GetSessionId())
	return &clefpb.TurnEvent{SessionId: in.GetSessionId()}, nil
}

func (g *Gateway) opSessionFork(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ForkSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	g.stateMu.RLock()
	orig := g.sessionsMeta[in.GetSessionId()]
	g.stateMu.RUnlock()
	if orig == nil {
		return nil, fmt.Errorf("session %q not found", in.GetSessionId())
	}
	forkID := fmt.Sprintf("sess-%d", time.Now().UTC().UnixNano())
	fork := &clefpb.Session{
		Id:               forkID,
		Title:            orig.GetTitle() + " (Fork)",
		ProjectId:        orig.GetProjectId(),
		AgentProfileId:   orig.GetAgentProfileId(),
		SandboxProfileId: orig.GetSandboxProfileId(),
		ParentSessionId:  orig.GetId(),
		ToolId:           orig.GetToolId(),
		PermissionMode:   orig.GetPermissionMode(),
		UpdatedAt:        time.Now().UTC().Format(time.RFC3339),
	}
	g.stateMu.Lock()
	g.sessionsMeta[forkID] = fork
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, forkID, fork)
	return fork, nil
}

func (g *Gateway) opSessionSend(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SendPromptRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := fallbackStr(in.GetSessionId(), "sess-default")
	prompt := strings.TrimSpace(in.GetPrompt())
	if prompt == "" {
		return nil, fmt.Errorf("prompt is required")
	}
	toolID := fallbackStr(in.GetToolId(), "claude")
	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())

	var userSeq int64
	if g.cfg.Sessions != nil {
		env, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID:      sid,
			CLI:            toolID,
			Type:           "chat.prompt",
			BlockID:        "blk-u-" + runID,
			BlockKind:      sessionlog.BlockText,
			IdempotencyKey: in.GetIdempotencyKey(),
			Payload:        map[string]string{"role": "user", "content": g.scrubber.ScrubString(prompt)},
		})
		if err == nil {
			userSeq = env.Seq
		}
	}

	reqSnap := proto.Clone(&in).(*clefpb.SendPromptRequest)
	runParentCtx := context.WithoutCancel(ctx)
	go func() {
		if submitErr := g.cfg.Loop.Submit(runParentCtx, sid, func(runCtx context.Context) error {
			return g.executeAgentTurn(runCtx, conn, sid, runID, toolID, prompt, reqSnap)
		}); submitErr != nil {
			slog.Debug("session loop submit ended", "sessionId", sid, "runId", runID, "err", submitErr)
		}
	}()

	return &clefpb.SendPromptResponse{RunId: runID, UserEventSeq: userSeq}, nil
}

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
	sid := fallbackStr(in.GetSessionId(), "default")
	digest, uri, err := g.cfg.Sessions.StoreAttachment(sid, in.GetContent())
	if err != nil {
		return nil, err
	}
	return &clefpb.UploadAttachmentResponse{
		Path:      uri,
		Sha256:    digest,
		SizeBytes: uint64(len(in.GetContent())),
	}, nil
}

func (g *Gateway) opSessionLoadBlocks(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.LoadSessionBlocksRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	limit := int(in.GetLimit())
	if limit <= 0 {
		limit = defaultLoadBlocksLimit
	}
	if limit > maxLoadBlocksLimit {
		limit = maxLoadBlocksLimit
	}
	if g.cfg.Sessions == nil {
		return &clefpb.LoadSessionBlocksResponse{SessionId: sid}, nil
	}
	events, err := g.cfg.Sessions.Replay(sid, 0)
	if err != nil {
		return nil, err
	}
	return paginateSessionEvents(sid, events, in.GetBeforeSeq(), limit), nil
}

type sequencedBlock struct {
	seq   int64
	block *clefpb.StreamBlock
}

func paginateSessionEvents(sid string, events []sessionlog.EventEnvelope, beforeSeq int64, limit int) *clefpb.LoadSessionBlocksResponse {
	var latestSeq int64
	filtered := make([]sequencedBlock, 0, len(events))
	for _, ev := range events {
		if ev.Seq > latestSeq {
			latestSeq = ev.Seq
		}
		if beforeSeq > 0 && ev.Seq >= beforeSeq {
			continue
		}
		blk, ok := envelopeToStreamBlock(ev)
		if !ok {
			continue
		}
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

func envelopeToStreamBlock(ev sessionlog.EventEnvelope) (*clefpb.StreamBlock, bool) {
	var payload map[string]any
	if len(ev.Payload) > 0 {
		if err := json.Unmarshal(ev.Payload, &payload); err != nil {
			payload = nil
		}
	}
	content, _ := payload["content"].(string)
	roleStr, _ := payload["role"].(string)
	title, _ := payload["title"].(string)
	role := clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT
	switch {
	case roleStr == "user" || ev.Type == "chat.prompt":
		role = clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER
	case roleStr == "system":
		role = clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM
	}
	id := ev.BlockID
	if id == "" {
		id = fmt.Sprintf("blk-seq-%d", ev.Seq)
	}
	var meta *clefpb.StreamBlockMeta
	if ev.AttachmentURI != "" {
		meta = &clefpb.StreamBlockMeta{AttachmentUri: ev.AttachmentURI}
	}
	return &clefpb.StreamBlock{
		Id:        id,
		SessionId: ev.SessionID,
		Role:      role,
		Kind:      sessionBlockKindToPB(ev.BlockKind),
		Title:     title,
		Content:   content,
		Streaming: false,
		Meta:      meta,
		CreatedAt: ev.CreatedAt.UTC().Format(time.RFC3339),
	}, true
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
	default:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT
	}
}

func (g *Gateway) executeAgentTurn(ctx context.Context, conn *peerConn, sessionID, runID, toolID, prompt string, sendReq *clefpb.SendPromptRequest) error {
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_STARTED, sessionID, &clefpb.TurnEvent{
		SessionId: sessionID, RunId: runID,
	})

	if g.needsTurnApproval(prompt) {
		reply, _, err := g.RequestApproval(ctx, conn, &clefpb.ApprovalRequest{
			ApprovalId:              "ap-" + runID,
			RunId:                   runID,
			SessionId:               sessionID,
			Kind:                    clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
			RiskLevel:               riskLevelForPrompt(prompt),
			TargetResource:          prompt,
			ImpactScope:             "Execute high-impact agent action in workspace",
			AllowRememberForProject: false,
		})
		if err != nil || reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_DENY {
			g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, sessionID, &clefpb.TurnEvent{
				SessionId: sessionID, RunId: runID, Error: "approval rejected",
			})
			return nil
		}
	}

	blockID := "blk-a-" + runID
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, sessionID, &clefpb.StreamBlock{
		Id: blockID, SessionId: sessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, ToolId: toolID, Streaming: true,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})

	output, execErr := g.runSandboxedTool(ctx, sessionID, runID, toolID, prompt, sendReq)
	scrubbed := g.scrubber.ScrubString(output)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, sessionID, &clefpb.ItemDelta{
		SessionId: sessionID, BlockId: blockID, Delta: scrubbed,
	})
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sessionID, &clefpb.StreamBlock{
		Id: blockID, SessionId: sessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, ToolId: toolID, Content: scrubbed, Streaming: false,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	if g.cfg.Sessions != nil {
		if _, _, appendErr := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: sessionID, CLI: toolID, Type: "item.completed", BlockID: blockID,
			BlockKind: sessionlog.BlockText, Payload: map[string]string{"content": scrubbed},
		}); appendErr != nil {
			slog.Debug("append item.completed failed", "sessionId", sessionID, "err", appendErr)
		}
	}
	errMsg := ""
	if execErr != nil {
		errMsg = execErr.Error()
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, sessionID, &clefpb.TurnEvent{
		SessionId: sessionID, RunId: runID, Error: errMsg,
	})
	return execErr
}

func (g *Gateway) runSandboxedTool(ctx context.Context, sessionID, runID, toolID, prompt string, sendReq *clefpb.SendPromptRequest) (string, error) {
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		return "", err
	}
	attachments, err := g.resolveValidatedAttachments(sessionID, sendReq.GetAttachments(), layout)
	if err != nil {
		return "", err
	}
	ep, baseMCPs := g.prepareComputerUseForRun()
	systemPrompt, mcpServers, mountedEnv := g.resolveMountedRunContext(sendReq.GetMountedSkills(), sendReq.GetMountedMcps(), baseMCPs)
	prep, err := isolation.PrepareEphemeralRun(isolation.AgentRunSpec{
		RunID:        runID,
		SolirHome:    g.cfg.SolirHome,
		CLI:          toolID,
		MCPServers:   mcpServers,
		SystemPrompt: systemPrompt,
	})
	if err != nil {
		return "", err
	}
	binPath := g.resolveToolBinary(toolID)
	if binPath == "" {
		return fmt.Sprintf("Tool %q is not installed yet. Open Settings -> Agent Isolation to scan or install via standard presets.", toolID), nil
	}
	snap := g.cfg.Policy.Snapshot()
	fullPrompt := appendAttachmentsToPrompt(prompt, attachments)
	args := append(append([]string(nil), prep.CLIArgs...), buildToolPromptArgs(toolID, fullPrompt, sendReq.GetModel(), sendReq.GetEffort())...)
	envOverlay := buildToolEnvOverlay(prep.EnvOverlay, ep, g.RuntimeSecrets(), mountedEnv)
	envUnset := g.applyMaasRunBinding(layout.Root, toolID, sendReq.GetModel(), envOverlay, &args)

	workDir := ""
	if pid := strings.TrimSpace(sendReq.GetProjectId()); pid != "" {
		workDir = g.ProjectDir(pid)
	}
	execGrants := g.grantsWithExplicitBinaryDir(snap.PathGrants, binPath, layout.Root)
	prepared, err := g.cfg.Driver.Prepare(ctx, sandbox.ExecSpec{
		SessionID:         sessionID,
		ProfileID:         snap.ActiveProfileID,
		WorkDir:           workDir,
		Binary:            binPath,
		Args:              args,
		Env:               envOverlay,
		EnvUnset:          envUnset,
		Layout:            layout,
		UserHome:          g.cfg.UserHome,
		Grants:            execGrants,
		ProxyURL:          g.ProxyURL(),
		ComputerUseSocket: ep.SocketPath,
		ComputerUseBinary: ep.BinaryPath,
	})
	if err != nil {
		return "", err
	}
	defer prepared.Cleanup()
	out, runErr := prepared.Cmd.CombinedOutput()
	if runErr != nil && len(out) == 0 {
		return runErr.Error(), runErr
	}
	return strings.TrimSpace(string(out)), runErr
}

func (g *Gateway) resolveValidatedAttachments(sessionID string, raw []string, layout *sandbox.SandboxLayout) ([]string, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	_, _, artifactsDir, err := layout.EnsureSessionDirs(sessionID)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(raw))
	for _, entry := range raw {
		trimmed := strings.TrimSpace(entry)
		if trimmed == "" {
			continue
		}
		resolved, rErr := g.resolveSingleAttachment(trimmed, artifactsDir)
		if rErr != nil {
			return nil, rErr
		}
		out = append(out, resolved)
	}
	return out, nil
}

func (g *Gateway) resolveSingleAttachment(ref, artifactsDir string) (string, error) {
	if strings.HasPrefix(ref, "solir://attachments/") {
		if g.cfg.Sessions == nil {
			return "", errors.New("sessionlog unavailable for attachment resolution")
		}
		_, digest, srcPath, err := g.cfg.Sessions.ResolveAttachmentURI(ref)
		if err != nil {
			return "", err
		}
		dstPath := filepath.Join(artifactsDir, digest)
		if err := copyAttachmentFile(srcPath, dstPath); err != nil {
			return "", err
		}
		return dstPath, nil
	}
	if g.cfg.Policy == nil || !g.cfg.Policy.IsPathWithinAllowedScope(ref) {
		return "", fmt.Errorf("attachment path %q is outside allowed sandbox scope", ref)
	}
	return filepath.Clean(ref), nil
}

func copyAttachmentFile(src, dst string) error {
	if _, err := os.Stat(dst); err == nil {
		return nil
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

func (g *Gateway) resolveMountedRunContext(
	rawSkills, rawMCPs []string,
	baseMCPs map[string]any,
) (string, map[string]any, map[string]string) {
	skills := dedupeNonEmptyStrings(rawSkills)
	mcps := dedupeNonEmptyStrings(rawMCPs)
	envAdd := make(map[string]string, 2)
	var mcpMap map[string]any
	if len(baseMCPs) > 0 {
		mcpMap = make(map[string]any, len(baseMCPs)+len(mcps))
		maps.Copy(mcpMap, baseMCPs)
	}

	grant, hasGrant := g.cfg.Policy.DiscoveryGrant()
	var promptParts []string
	if len(skills) > 0 {
		envAdd["SOLIR_MOUNTED_SKILLS"] = strings.Join(skills, ",")
		promptParts = append(promptParts, g.buildMountedSkillsPrompt(skills, grant, hasGrant))
	}
	if len(mcps) > 0 {
		envAdd["SOLIR_MOUNTED_MCPS"] = strings.Join(mcps, ",")
		mcpMap = g.mergeMountedMCPConfigs(mcps, mcpMap, grant, hasGrant)
	}
	return strings.Join(promptParts, "\n"), mcpMap, envAdd
}

func (g *Gateway) buildMountedSkillsPrompt(skills []string, grant sandbox.DiscoveryGrant, hasGrant bool) string {
	var sb strings.Builder
	sb.WriteString("Active mounted skills: " + strings.Join(skills, ", "))
	if !hasGrant || !grant.AllowsPathScan() || g.cfg.UserHome == "" {
		return sb.String()
	}
	discovered := localenv.ScanSkills(g.cfg.UserHome, grant)
	byName := make(map[string]localenv.LocalSkill, len(discovered))
	for _, sk := range discovered {
		byName[strings.ToLower(sk.Name)] = sk
	}
	for _, name := range skills {
		sk, ok := byName[strings.ToLower(name)]
		if !ok {
			continue
		}
		sb.WriteString("\n- " + sk.Name + ": " + sk.Desc)
	}
	return sb.String()
}

func (g *Gateway) mergeMountedMCPConfigs(
	mcps []string,
	dst map[string]any,
	grant sandbox.DiscoveryGrant,
	hasGrant bool,
) map[string]any {
	if !hasGrant || g.cfg.UserHome == "" {
		return dst
	}
	discovered := localenv.ScanMCPServers(g.cfg.UserHome, grant)
	byName := make(map[string]localenv.DiscoveredMCPServer, len(discovered))
	for _, m := range discovered {
		byName[strings.ToLower(m.Name)] = m
	}
	for _, name := range mcps {
		m, ok := byName[strings.ToLower(name)]
		if !ok {
			continue
		}
		if dst == nil {
			dst = make(map[string]any, len(mcps))
		}
		if _, exists := dst[m.Name]; exists {
			continue
		}
		entry := map[string]any{}
		if m.Command != "" {
			entry["command"] = m.Command
			entry["args"] = m.Args
		}
		if m.URL != "" {
			entry["url"] = m.URL
		}
		dst[m.Name] = entry
	}
	return dst
}

func dedupeNonEmptyStrings(items []string) []string {
	var out []string
	for _, item := range items {
		t := strings.TrimSpace(item)
		if t == "" || slices.Contains(out, t) {
			continue
		}
		out = append(out, t)
	}
	return out
}

func (g *Gateway) prepareComputerUseForRun() (computeruse.Endpoint, map[string]any) {
	ep, ok := g.activeComputerUseEndpoint()
	if !ok || g.cfg.ComputerUse == nil {
		return computeruse.Endpoint{}, nil
	}
	cuaCfg, ok := g.cfg.ComputerUse.MCPServerConfig()
	if !ok {
		return computeruse.Endpoint{}, nil
	}
	return ep, map[string]any{"cua-driver": cuaCfg}
}

func buildToolEnvOverlay(
	prepEnv map[string]string,
	ep computeruse.Endpoint,
	secrets map[string]string,
	mountedEnv map[string]string,
) map[string]string {
	envOverlay := make(map[string]string, len(prepEnv)+len(secrets)+len(mountedEnv)+4)
	maps.Copy(envOverlay, prepEnv)
	if ep.Active {
		envOverlay["CUA_DRIVER_EMBEDDED"] = "1"
		if ep.HostBundleID != "" {
			envOverlay["CUA_DRIVER_HOST_BUNDLE_ID"] = ep.HostBundleID
		}
	}
	for k, v := range secrets {
		if strings.HasPrefix(k, MaasSecretKeyPrefix) {
			continue
		}
		envOverlay[k] = v
	}
	maps.Copy(envOverlay, mountedEnv)
	return envOverlay
}

func appendAttachmentsToPrompt(prompt string, attachments []string) string {
	if len(attachments) == 0 {
		return prompt
	}
	return prompt + "\n\nAttached files:\n- " + strings.Join(attachments, "\n- ")
}

func (g *Gateway) applyMaasRunBinding(
	sandboxRoot, toolID, selectedModel string,
	env map[string]string,
	args *[]string,
) []string {
	spec := g.buildMaasBindingSpec(sandboxRoot, strings.ToLower(toolID), selectedModel)
	binding, err := isolation.PrepareCLIMaaSBinding(spec)
	if err != nil || binding == nil {
		return nil
	}
	for _, k := range binding.EnvUnset {
		delete(env, k)
	}
	maps.Copy(env, binding.EnvOverlay)
	*args = append(append([]string(nil), binding.CLIArgs...), *args...)
	return binding.EnvUnset
}

func (g *Gateway) buildMaasBindingSpec(sandboxRoot, cliID, selectedModel string) isolation.MaaSBindingSpec {
	g.stateMu.RLock()
	cfg, ok := g.maasRouting[cliID]
	var prov *maas.MaasProvider
	if ok && cfg.Mode == "maas" {
		prov = g.maasProviders[cfg.ProviderID]
	}
	g.stateMu.RUnlock()

	if prov == nil || !prov.Enabled {
		return isolation.MaaSBindingSpec{CLI: cliID, Mode: "native"}
	}
	modelID := fallbackStr(selectedModel, cfg.DefaultModel)
	models := make([]isolation.MaaSModelSpec, 0, len(prov.Models))
	for _, m := range prov.Models {
		models = append(models, isolation.MaaSModelSpec{
			ID: m.ID, ContextWindow: m.ContextWindow, MaxOutputTokens: m.MaxOutputTokens,
			Reasoning: m.Reasoning, Vision: m.Vision,
		})
	}
	return isolation.MaaSBindingSpec{
		SandboxRoot: sandboxRoot, CLI: cliID, Mode: "maas",
		ProviderID: prov.ID, ProviderName: prov.Name,
		RootURL: prov.RootURL, V1URL: prov.V1URL, APIKey: g.resolveMaasAPIKey(prov.ID),
		SelectedModel: modelID, Models: models,
	}
}

func (g *Gateway) grantsWithExplicitBinaryDir(base []sandbox.PathGrant, binPath, sandboxRoot string) []sandbox.PathGrant {
	out := append([]sandbox.PathGrant(nil), base...)
	binDir := filepath.Clean(filepath.Dir(strings.TrimSpace(binPath)))
	if binDir == "" || binDir == "." || binDir == "/" {
		return out
	}
	if strings.HasPrefix(binDir, filepath.Clean(sandboxRoot)) {
		return out
	}
	if err := sandbox.ValidateGrantPath(binDir, g.cfg.UserHome); err != nil {
		return out
	}
	return append(out, sandbox.PathGrant{
		Path:   binDir,
		Access: sandbox.AccessReadOnly,
		Scope:  sandbox.ScopeOnce,
	})
}

func (g *Gateway) resolveToolBinary(toolID string) string {
	if g.cfg.Tools == nil {
		return tools.ExplicitEnvToolPath(toolID, g.cfg.UserHome)
	}
	for _, entry := range g.cfg.Tools.List().Tools {
		if entry.ID == toolID && entry.Installed {
			return entry.BinaryPath
		}
	}
	return ""
}

func buildToolPromptArgs(toolID, prompt, model, effort string) []string {
	cli := strings.ToLower(strings.TrimSpace(toolID))
	var args []string
	switch cli {
	case "codex":
		args = []string{"exec", "--skip-git-repo-check"}
		if model != "" {
			args = append(args, "--model", model)
		}
		return append(args, prompt)
	default:
		if model != "" {
			args = append(args, "--model", model)
		}
		if effort != "" && cli == "claude" {
			args = append(args, "--effort", effort)
		}
		return append(args, "-p", prompt)
	}
}

func (g *Gateway) needsTurnApproval(prompt string) bool {
	mode := g.currentPermissionMode()
	if mode == clefpb.PermissionMode_PERMISSION_MODE_STRICT {
		return true
	}
	lower := strings.ToLower(prompt)
	for _, kw := range []string{"deploy", "push", "merge", "delete", "rm -rf", "migrate", "release", "publish", "drop"} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

func riskLevelForPrompt(prompt string) clefpb.RiskLevel {
	lower := strings.ToLower(prompt)
	for _, kw := range []string{"rm -rf", "drop", "delete", "publish", "deploy", "secret", "key"} {
		if strings.Contains(lower, kw) {
			return clefpb.RiskLevel_RISK_LEVEL_CRITICAL
		}
	}
	return clefpb.RiskLevel_RISK_LEVEL_HIGH
}

func (g *Gateway) currentPermissionMode() clefpb.PermissionMode {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	return g.permissionMode
}

func fallbackStr(v, def string) string {
	if strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}
