package remote

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

type persistedHostProfile struct {
	ID                string `json:"id"`
	Name              string `json:"name"`
	Host              string `json:"host"`
	Port              int32  `json:"port"`
	Username          string `json:"username"`
	IdentityPath      string `json:"identityPath,omitempty"`
	FidoResidentAuth  bool   `json:"fidoResidentAuth,omitempty"`
	StrictKnownHosts  *bool  `json:"strictKnownHosts,omitempty"`
	KnownHostsPath    string `json:"knownHostsPath,omitempty"`
	RemoteSocketPath  string `json:"remoteSocketPath,omitempty"`
	LocalTunnelSocket string `json:"localTunnelSocket,omitempty"`
	State             string `json:"state,omitempty"`
	LastConnectedAt   string `json:"lastConnectedAt,omitempty"`
}

type activeTunnel struct {
	hostID      string
	localSocket string
	cancel      context.CancelFunc
	done        chan struct{}
}

func (m *Manager) load() error {
	raw, err := os.ReadFile(m.storePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read ssh hosts config: %w", err)
	}
	var payload persistedSSHHostsFile
	if err := json.Unmarshal(raw, &payload); err != nil {
		return fmt.Errorf("decode ssh hosts config: %w", err)
	}
	loaded := make(map[string]*clefpb.SshHostProfile, len(payload.Hosts))
	for _, rec := range payload.Hosts {
		profile, err := decodePersistedHostProfile(rec)
		if err != nil {
			return err
		}
		loaded[profile.Id] = profile
	}
	m.hosts = loaded
	return nil
}

func decodePersistedHostProfile(rec persistedHostProfile) (*clefpb.SshHostProfile, error) {
	if rec.ID == "" {
		return nil, errors.New("persisted ssh host entry missing id")
	}
	strictKnownHosts := true
	if rec.StrictKnownHosts != nil {
		strictKnownHosts = *rec.StrictKnownHosts
	}
	candidate := &clefpb.SshHostProfile{
		Id:               rec.ID,
		Name:             rec.Name,
		Host:             rec.Host,
		Port:             rec.Port,
		Username:         rec.Username,
		IdentityPath:     rec.IdentityPath,
		FidoResidentAuth: rec.FidoResidentAuth,
		StrictKnownHosts: strictKnownHosts,
		KnownHostsPath:   rec.KnownHostsPath,
		RemoteSocketPath: rec.RemoteSocketPath,
		LastConnectedAt:  rec.LastConnectedAt,
	}
	valid, err := ValidateHostProfile(candidate)
	if err != nil {
		return nil, fmt.Errorf("invalid persisted ssh host %q: %w", rec.ID, err)
	}
	valid.State = StateDisconnected
	valid.LocalTunnelSocket = ""
	valid.LastError = ""
	return valid, nil
}

func (m *Manager) saveLocked() error {
	ids := make([]string, 0, len(m.hosts))
	for id := range m.hosts {
		ids = append(ids, id)
	}
	slices.Sort(ids)

	items := make([]persistedHostProfile, 0, len(ids))
	for _, id := range ids {
		host := m.hosts[id]
		strict := host.GetStrictKnownHosts()
		items = append(items, persistedHostProfile{
			ID:               host.GetId(),
			Name:             host.GetName(),
			Host:             host.GetHost(),
			Port:             host.GetPort(),
			Username:         host.GetUsername(),
			IdentityPath:     host.GetIdentityPath(),
			FidoResidentAuth: host.GetFidoResidentAuth(),
			StrictKnownHosts: &strict,
			KnownHostsPath:   host.GetKnownHostsPath(),
			RemoteSocketPath: host.GetRemoteSocketPath(),
			State:            StateDisconnected,
			LastConnectedAt:  host.GetLastConnectedAt(),
		})
	}
	return statefile.WriteJSON(m.storePath, persistedSSHHostsFile{Version: 1, Hosts: items})
}
