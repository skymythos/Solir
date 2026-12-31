package clef

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
	"google.golang.org/protobuf/proto"
)

type legacyIMChannelRecord struct {
	ID                      string `json:"id"`
	Provider                string `json:"provider"`
	DisplayName             string `json:"displayName"`
	AppID                   string `json:"appId"`
	DefaultChatID           string `json:"defaultChatId"`
	DefaultProjectID        string `json:"defaultProjectId"`
	Locale                  string `json:"locale"`
	Enabled                 bool   `json:"enabled"`
	AllowNonRedlineApproval bool   `json:"allowNonRedlineApproval"`
	CredentialKeyRef        string `json:"credentialKeyRef"`
}

func snapshotMessages[T proto.Message](items map[string]T) []T {
	list := make([]T, 0, len(items))
	for _, id := range slices.Sorted(maps.Keys(items)) {
		list = append(list, proto.CloneOf(items[id]))
	}
	return list
}

func restoreByID[T interface{ GetId() string }](dst map[string]T, items []T) error {
	clear(dst)
	for _, item := range items {
		id := item.GetId()
		if id == "" || id != strings.TrimSpace(id) {
			return fmt.Errorf("invalid %T ID", item)
		}
		if _, exists := dst[id]; exists {
			return fmt.Errorf("duplicate %T ID", item)
		}
		dst[id] = item
	}
	return nil
}

type persistedCheckpoint struct {
	CheckpointID string `json:"checkpointId"`
	SessionID    string `json:"sessionId"`
	UserEventSeq int64  `json:"userEventSeq"`
	TreeSHA      string `json:"treeSha,omitempty"`
	AfterTree    string `json:"afterTree,omitempty"`
	WorkDir      string `json:"workDir,omitempty"`
	Prompt       string `json:"prompt,omitempty"`
	CreatedAt    string `json:"createdAt,omitempty"`
}

type persistedGatewayState struct {
	LastDaemonEpoch          int64                                                   `json:"lastDaemonEpoch,omitempty"`
	PermissionMode           int32                                                   `json:"permissionMode,omitempty"`
	Locale                   string                                                  `json:"locale,omitempty"`
	LocalePrefSeq            int64                                                   `json:"localePrefSeq,omitempty"`
	Projects                 statefile.Messages[*clefpb.Project]                     `json:"projects,omitempty"`
	Sessions                 statefile.Messages[*clefpb.Session]                     `json:"sessions,omitempty"`
	Profiles                 statefile.Messages[*clefpb.AgentProfile]                `json:"profiles,omitempty"`
	Automations              statefile.Messages[*clefpb.Automation]                  `json:"automations,omitempty"`
	MaasProviders            []*maas.MaasProvider                                    `json:"maasProviders,omitempty"`
	MaasRouting              map[string]maas.CLIRoutingConfig                        `json:"maasRouting,omitempty"`
	CoordinationPolicies     map[string]orchestration.Override                       `json:"coordinationPolicies,omitempty"`
	CoordinationWaves        []orchestration.Wave                                    `json:"coordinationWaves,omitempty"`
	PendingWakeups           []orchestration.Wake                                    `json:"pendingWakeups,omitempty"`
	WaveDepthByParent        map[string]int                                          `json:"waveDepthByParent,omitempty"`
	ProjectDAGs              statefile.Messages[*clefpb.DagSnapshot]                 `json:"projectDags,omitempty"`
	SessionQueues            map[string]statefile.Messages[*clefpb.QueuedMessage]    `json:"sessionQueues,omitempty"`
	SessionCheckpoints       map[string][]persistedCheckpoint                        `json:"sessionCheckpoints,omitempty"`
	Subagents                map[string]statefile.Messages[*clefpb.SubagentActivity] `json:"subagents,omitempty"`
	ConnectorActiveClusterID string                                                  `json:"connectorActiveClusterId,omitempty"`
	ConnectorProfiles        []connector.ClusterProfile                              `json:"connectorProfiles,omitempty"`
	RemoteConvBySession      map[string]string                                       `json:"remoteConvBySession,omitempty"`
	ImChannels               []legacyIMChannelRecord                                 `json:"imChannels,omitempty"`
}

func defaultMaasRouting() map[string]maas.CLIRoutingConfig {
	out := make(map[string]maas.CLIRoutingConfig, len(maas.TargetCLIs))
	for _, cli := range maas.TargetCLIs {
		out[cli] = maas.CLIRoutingConfig{Mode: "native"}
	}
	return out
}

func (g *Gateway) stateMetaPath() string {
	if g.cfg.SolirHome == "" {
		return ""
	}
	return filepath.Join(g.cfg.SolirHome, "meta", "gateway_state.json")
}

func (g *Gateway) loadPersistedState() error {
	state := &persistedGatewayState{}
	raw, err := os.ReadFile(g.stateMetaPath())
	if err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("read gateway state: %w", err)
	}
	if err == nil {
		if err := json.Unmarshal(raw, &state); err != nil {
			return fmt.Errorf("decode gateway state: %w", err)
		}
		if state == nil {
			return errors.New("gateway state is null")
		}
		if err := g.applyLoadedGatewayState(state); err != nil {
			return fmt.Errorf("restore gateway state: %w", err)
		}
	}
	if g.cfg.Bus != nil {
		g.cfg.Bus.EnsureEpochAfter(state.LastDaemonEpoch)
	}
	g.savePersistedState()
	g.refreshScrubberSecrets()
	return nil
}

func (g *Gateway) applyLoadedGatewayState(st *persistedGatewayState) error {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	if st.PermissionMode != 0 {
		g.permissionMode = clefpb.PermissionMode(st.PermissionMode)
	}
	if st.Locale != "" {
		g.locale = st.Locale
		g.localePrefSeq = st.LocalePrefSeq
	}
	if err := errors.Join(
		restoreByID(g.projectsMeta, st.Projects),
		restoreByID(g.sessionsMeta, st.Sessions),
		restoreByID(g.profiles, st.Profiles),
		restoreByID(g.automations, st.Automations),
	); err != nil {
		return err
	}
	for _, sess := range g.sessionsMeta {
		sess.PendingApproval = g.hasPendingApprovalForSessionLocked(sess.GetId())
		stopGoal(sess, "restart")
	}
	g.restoreProvidersLocked(st)
	if err := g.restoreCoordinationPolicies(st.CoordinationPolicies); err != nil {
		return err
	}
	if err := g.restoreAsyncCoordinationState(st.CoordinationWaves, st.PendingWakeups, st.WaveDepthByParent); err != nil {
		return err
	}
	g.restoreSessionCheckpointsLocked(st.SessionCheckpoints)
	g.orch.ImportDAGSnapshots(st.ProjectDAGs)
	g.orch.ImportSessionQueues(st.SessionQueues)
	g.orch.ImportSubagents(st.Subagents)
	g.restoreRemoteConvAliases(st.RemoteConvBySession)
	if g.connector != nil && (st.ConnectorActiveClusterID != "" || len(st.ConnectorProfiles) > 0) {
		g.connector.LoadPersisted(st.ConnectorActiveClusterID, st.ConnectorProfiles)
	}
	if len(st.ImChannels) > 0 {
		g.legacyIMChannels = append([]legacyIMChannelRecord(nil), st.ImChannels...)
	}
	return nil
}

func (g *Gateway) savePersistedState() {
	if err := g.writePersistedState(); err != nil {
		slog.Error("save gateway state failed", "err", err)
	}
}

func (g *Gateway) writePersistedState() error {
	g.persistMu.Lock()
	defer g.persistMu.Unlock()
	return g.writePersistedStateLocked()
}

func (g *Gateway) writePersistedStateLocked() error {
	if g.stateMetaPath() == "" {
		return nil
	}
	return g.writePersistedPayloadLocked(g.snapshotPersistPayload())
}

func (g *Gateway) writePersistedPayloadLocked(payload persistedGatewayState) error {
	path := g.stateMetaPath()
	if path == "" {
		return nil
	}
	return statefile.WriteJSON(path, payload)
}

func (g *Gateway) snapshotPersistPayload() persistedGatewayState {
	return g.snapshotWithCoordination(g.coordinationSnapshot())
}

func (g *Gateway) snapshotWithCoordination(coordination orchestration.Ledger) persistedGatewayState {
	var epoch int64
	if g.cfg.Bus != nil {
		epoch = g.cfg.Bus.PublicationEpoch()
	}
	waves, wakeups, waveDepths := coordination.Persisted()
	projectDAGs := g.orch.ExportDAGSnapshots()
	sessionQueues := g.orch.ExportSessionQueues()
	subagents := g.orch.ExportSubagents()

	g.stateMu.RLock()
	defer g.stateMu.RUnlock()

	projs := snapshotMessages(g.projectsMeta)
	sessions := snapshotMessages(g.sessionsMeta)
	for _, sess := range sessions {
		sess.PendingApproval = false
	}
	checkpoints := g.snapshotSessionCheckpointsLocked()
	profiles := snapshotMessages(g.profiles)
	automations := snapshotMessages(g.automations)
	provs := make([]*maas.MaasProvider, 0, len(g.maasProviders))
	for _, pr := range g.maasProviders {
		cp := *pr
		cp.MaskedAPIKey = ""
		provs = append(provs, &cp)
	}
	sort.Slice(provs, func(i, j int) bool { return provs[i].ID < provs[j].ID })
	routing := make(map[string]maas.CLIRoutingConfig, len(g.maasRouting))
	maps.Copy(routing, g.maasRouting)
	var connActive string
	var connProfiles []connector.ClusterProfile
	if g.connector != nil {
		snap := g.connector.Snapshot()
		connActive = snap.ActiveClusterID
		connProfiles = snap.Profiles
	}
	remoteConvMap := g.snapshotRemoteConvAliases()

	return persistedGatewayState{
		LastDaemonEpoch:          epoch,
		PermissionMode:           int32(g.permissionMode),
		Locale:                   g.locale,
		LocalePrefSeq:            g.localePrefSeq,
		Projects:                 projs,
		Sessions:                 sessions,
		Profiles:                 profiles,
		Automations:              automations,
		MaasProviders:            provs,
		MaasRouting:              routing,
		CoordinationPolicies:     coordination.Policies,
		CoordinationWaves:        waves,
		PendingWakeups:           wakeups,
		WaveDepthByParent:        waveDepths,
		ProjectDAGs:              projectDAGs,
		SessionQueues:            sessionQueues,
		SessionCheckpoints:       checkpoints,
		Subagents:                subagents,
		ConnectorActiveClusterID: connActive,
		ConnectorProfiles:        connProfiles,
		RemoteConvBySession:      remoteConvMap,
	}
}

func (g *Gateway) refreshScrubberSecrets() {
	vals := g.secrets.Values()
	vals = append(vals, g.coordinatorSecrets()...)
	if g.relay != nil {
		vals = append(vals, g.relay.ActiveLeaseSecrets()...)
	}
	g.scrubber.SetSecrets(vals)
}

func (g *Gateway) restoreSessionCheckpointsLocked(src map[string][]persistedCheckpoint) {
	for sid, list := range src {
		if sid == "" || len(list) == 0 {
			continue
		}
		copied := make([]persistedCheckpoint, 0, len(list))
		for _, cp := range list {
			if cp.CheckpointID == "" {
				continue
			}
			if cp.SessionID == "" {
				cp.SessionID = sid
			}
			copied = append(copied, cp)
		}
		if len(copied) > 0 {
			g.sessionCheckpoints[sid] = copied
		}
	}
}

func (g *Gateway) snapshotSessionCheckpointsLocked() map[string][]persistedCheckpoint {
	if len(g.sessionCheckpoints) == 0 {
		return nil
	}
	out := make(map[string][]persistedCheckpoint, len(g.sessionCheckpoints))
	for sid, list := range g.sessionCheckpoints {
		if sid == "" || len(list) == 0 {
			continue
		}
		copied := append([]persistedCheckpoint(nil), list...)
		sort.Slice(copied, func(i, j int) bool {
			if copied[i].UserEventSeq != copied[j].UserEventSeq {
				return copied[i].UserEventSeq < copied[j].UserEventSeq
			}
			return copied[i].CheckpointID < copied[j].CheckpointID
		})
		out[sid] = copied
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (g *Gateway) restoreProvidersLocked(st *persistedGatewayState) {
	for _, prov := range st.MaasProviders {
		if prov != nil && prov.ID != "" {
			prov.MaskedAPIKey = ""
			g.maasProviders[prov.ID] = prov
		}
	}
	maps.Copy(g.maasRouting, st.MaasRouting)

}
