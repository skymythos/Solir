package clef

import (
	"context"
	"fmt"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/tools"
	"google.golang.org/protobuf/proto"
	"slices"
	"strings"
	"time"
)

func (g *Gateway) opBootstrap(_ context.Context, conn *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	resp, err := g.bootstrapForPeer(conn, clefpb.SyncTopic_SYNC_TOPIC_SESSIONS)
	if err != nil {
		return nil, err
	}
	g.replayPersistedSubagentsToConn(conn)
	return resp, nil
}

func (g *Gateway) bootstrapForPeer(conn *peerConn, topic clefpb.SyncTopic) (*clefpb.BootstrapResponse, error) {
	if conn == nil || !isLocalIPCTransport(conn.peer.Transport) {
		return g.buildBootstrap()
	}
	return g.bootstrapState(topic == clefpb.SyncTopic_SYNC_TOPIC_SESSIONS && conn.peer.DevicePubKeyHex != "", true)
}

func (g *Gateway) buildBootstrap() (*clefpb.BootstrapResponse, error) {
	return g.bootstrapState(false, false)
}

func (g *Gateway) bootstrapState(withStreams, local bool) (*clefpb.BootstrapResponse, error) {
	daemonPub, epoch, topicSeqs, blocks := g.snapshotBootstrapRuntime(withStreams)
	mode, locale, prefSeq, sessions, approvals := g.snapshotBootstrapMeta()
	profiles := g.listProfilesSortedPB()
	automations := g.listAutomationsSortedPB()
	sbPB, skillsPB, mcpsPB := g.buildBootstrapSandboxAndDiscovery()
	rawTools, toolEntries := g.snapshotBootstrapTools()

	return &clefpb.BootstrapResponse{
		DaemonEpoch:        epoch,
		DaemonPublicKeyHex: daemonPub,
		PermissionMode:     mode,
		GuardianPolicy:     g.guardianSnapshot(),
		Locale:             &clefpb.LocaleSettings{Locale: locale, PrefSeq: prefSeq},
		Sandbox:            sbPB,
		P2P: &clefpb.P2PStatus{
			Product: "Solir", Architecture: "Stave x Clef", Transport: "unix-socket / iroh-pqc",
			Mode: "local-first", PqcHandshake: "X25519+ML-KEM-1024", PqcUpdater: "TUF+Ed25519+ML-DSA-87",
		},
		Projects:      g.listProjectsPB(),
		Sessions:      sessions,
		Profiles:      profiles,
		Automations:   automations,
		Tools:         toolEntries,
		Approvals:     approvals,
		Clis:          g.buildBootstrapCLIs(rawTools),
		Skills:        skillsPB,
		McpServers:    mcpsPB,
		Maas:          g.maasSnapshot(local),
		TopicSeqs:     topicSeqs,
		InitialBlocks: blocks,
		Connector:     g.connectorSnapshotPB(),
	}, nil
}

func (g *Gateway) sessionSnapshot(sessionID string) *clefpb.Session {
	if sessionID == "" {
		return nil
	}
	g.stateMu.RLock()
	sess := proto.CloneOf(g.sessionsMeta[sessionID])
	g.stateMu.RUnlock()
	g.refreshSessionCounters(sess)
	return sess
}

func (g *Gateway) refreshSessionCounters(sess *clefpb.Session) {
	if sess == nil || g.cfg.Sessions == nil {
		return
	}
	sess.LatestRun = g.runSnapshot(sess.GetId())
	sess.AgentCapabilities = nil
	if c, ok := g.adapters.SessionCapabilities(sess.ToolId, sess.Id); ok && !sess.Archived && g.localThread(sess) && g.sessionCatalogAllowed(sess.ToolId) {
		sess.AgentCapabilities = projection.AgentCapabilities(c)
	}
	sess.CompactReady = !sess.Archived && g.adapters.CanCompact(sess.ToolId, sess.Id) && g.localThread(sess)
	sum, ok := g.cfg.Sessions.Summary(sess.GetId())
	if !ok {
		return
	}
	sess.Revision = sum.Revision()
	sess.Epoch = sum.Epoch
	sess.LastSeq = sum.LastSeq
	sess.EventCount = clampInt32(sum.EventCount)
	if stamp := sum.UpdatedAt.UTC().Format(time.RFC3339); stamp > sess.GetUpdatedAt() {
		sess.UpdatedAt = stamp
	}
}

func (g *Gateway) sessionCatalogAllowed(tool string) bool {
	if tool != "codex" {
		return true
	}
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	route := g.maasRouting[tool]
	provider := g.maasProviders.Chat(route.ProviderID)
	return magpieModel(tool) == "" && (route.Mode != "maas" || provider == nil || !provider.Enabled)
}

func (g *Gateway) projectMainSessionID(projectID string) string {
	return g.projectSnapshot(projectID).GetMainSessionId()
}

func (g *Gateway) checkActiveProject(id string) error {
	if id == "" {
		return nil
	}
	p := g.projectSnapshot(id)
	if p == nil || p.GetArchived() {
		return fmt.Errorf("active project %q not found", id)
	}
	return nil
}

func (g *Gateway) snapshotBootstrapMeta() (
	mode clefpb.PermissionMode,
	locale string,
	prefSeq int64,
	sessions []*clefpb.Session,
	approvals []*clefpb.ApprovalRecord,
) {
	g.stateMu.RLock()
	mode = g.permissionMode
	locale = g.locale
	prefSeq = g.localePrefSeq
	sessions = snapshotMessages(g.sessionsMeta)
	approvals = snapshotMessages(g.approvals)
	g.stateMu.RUnlock()
	for _, sess := range sessions {
		g.refreshSessionCounters(sess)
	}
	slices.SortStableFunc(sessions, func(a, b *clefpb.Session) int {
		return strings.Compare(b.GetUpdatedAt(), a.GetUpdatedAt())
	})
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
	sbPB := projection.SandboxSettings(g.cfg.Policy.Snapshot(), g.cfg.UserHome)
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
	return listed.Tools, projection.Tools(listed).GetTools()
}

func (g *Gateway) snapshotBootstrapRuntime(withStreams bool) (string, int64, map[int32]int64, []*clefpb.StreamBlock) {
	daemonPub := ""
	if g.cfg.Trust != nil {
		daemonPub = g.cfg.Trust.DaemonPublicKeyHex()
	}
	if g.cfg.Bus == nil {
		return daemonPub, 0, nil, nil
	}
	epoch, seq, blocks := g.streams.Snapshot(g.cfg.Bus, withStreams)
	return daemonPub, epoch, seq, blocks
}
