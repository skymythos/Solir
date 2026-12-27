package connector

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/httpbody"
)

const (
	methodDeviceUnpair = "device.unpair"
	pairResponseLimit  = 1 << 20
)

func (m *Manager) PairAndConnect(ctx context.Context, endpointURL, label, pairingCode, deviceName string) (ClusterProfile, error) {
	normalized, err := NormalizeEndpointURL(endpointURL)
	if err != nil {
		return ClusterProfile{}, err
	}
	code := strings.TrimSpace(pairingCode)
	if code == "" {
		return ClusterProfile{}, ErrInvalidRequest
	}
	clusterID := DeriveClusterID(normalized)
	devID, devLabel := resolveDeviceIdentity(deviceName)
	exchanged, err := m.exchangePairingCode(ctx, normalized, code, devID, devLabel)
	if err != nil {
		return ClusterProfile{}, err
	}
	if strings.TrimSpace(exchanged.Token) == "" {
		return ClusterProfile{}, errors.New("exchange did not return device credential")
	}
	if m.cfg.PersistSecrets != nil {
		m.cfg.PersistSecrets(map[string]string{ClusterSecretKey(clusterID): exchanged.Token}, nil)
	}
	profile := m.storePairedProfile(clusterID, normalized, label, exchanged.DeviceID, devLabel)
	m.signalWake()
	m.notifyStateChanged()
	return profile, nil
}

func (m *Manager) storePairedProfile(clusterID, endpoint, label, deviceID, deviceName string) ClusterProfile {
	m.mu.Lock()
	existing := m.profiles[clusterID]
	profile := ClusterProfile{
		ClusterID:      clusterID,
		Label:          defaultClusterLabel(endpoint, label),
		EndpointURL:    endpoint,
		Paired:         true,
		State:          StateConnecting,
		DeviceID:       deviceID,
		DeviceName:     deviceName,
		Revision:       existing.Revision,
		Directories:    cloneDirectories(existing.Directories),
		Capabilities:   m.resolvedCapabilities(existing.Capabilities),
		LastSeenUnixMs: time.Now().UTC().UnixMilli(),
	}
	m.profiles[clusterID] = profile
	m.activeClusterID = clusterID
	prev := m.session
	m.session = nil
	m.mu.Unlock()
	if prev != nil {
		prev.closeConn()
	}
	return cloneProfile(profile)
}

type exchangeResponse struct {
	DeviceID   string `json:"deviceId"`
	Token      string `json:"token"`
	TunnelPath string `json:"tunnelPath"`
}

func (m *Manager) exchangePairingCode(ctx context.Context, endpoint, code, deviceID, deviceName string) (exchangeResponse, error) {
	payload, err := json.Marshal(struct {
		Code       string `json:"code"`
		DeviceID   string `json:"deviceId"`
		DeviceName string `json:"deviceName"`
		OS         string `json:"os"`
		Arch       string `json:"arch"`
		Version    string `json:"version"`
	}{
		Code:       code,
		DeviceID:   deviceID,
		DeviceName: deviceName,
		OS:         runtime.GOOS,
		Arch:       runtime.GOARCH,
		Version:    connectorClientVersion,
	})
	if err != nil {
		return exchangeResponse{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint+"/api/v1/skybot/local-connector/device/exchange", bytes.NewReader(payload))
	if err != nil {
		return exchangeResponse{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	status, body, err := httpbody.Do(m.httpClient, req, pairResponseLimit)
	if err != nil {
		return exchangeResponse{}, err
	}
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		return exchangeResponse{}, fmt.Errorf("connector pairing failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
	}
	var out exchangeResponse
	if err := json.Unmarshal(body, &out); err != nil {
		return exchangeResponse{}, err
	}
	return out, nil
}

func (m *Manager) SwitchCluster(_ context.Context, clusterID string) (Snapshot, error) {
	target := strings.TrimSpace(clusterID)
	m.mu.Lock()
	p, ok := m.profiles[target]
	if !ok {
		m.mu.Unlock()
		return Snapshot{}, ErrNotPaired
	}
	if m.activeClusterID == target {
		snap := Snapshot{ActiveClusterID: m.activeClusterID, Profiles: sortedProfileSlice(m.profiles)}
		m.mu.Unlock()
		return snap, nil
	}
	m.activeClusterID = target
	if p.Paired {
		p.State = StateConnecting
		m.profiles[target] = p
	}
	prev := m.session
	m.session = nil
	snap := Snapshot{ActiveClusterID: m.activeClusterID, Profiles: sortedProfileSlice(m.profiles)}
	m.mu.Unlock()
	if prev != nil {
		prev.closeConn()
	}
	m.signalWake()
	m.notifyStateChanged()
	return snap, nil
}

func (m *Manager) UnpairCluster(ctx context.Context, clusterID string) (Snapshot, error) {
	target := strings.TrimSpace(clusterID)
	if target == "" {
		m.mu.RLock()
		target = m.activeClusterID
		m.mu.RUnlock()
	}
	if target == "" {
		return m.Snapshot(), nil
	}
	if _, err := m.CallRemoteRPC(ctx, target, methodDeviceUnpair, map[string]any{}); err != nil {
		_ = err
	}
	if m.cfg.PersistSecrets != nil {
		m.cfg.PersistSecrets(nil, []string{ClusterSecretKey(target)})
	}
	snap := m.removeClusterProfile(target)
	m.signalWake()
	m.notifyStateChanged()
	return snap, nil
}

func (m *Manager) removeClusterProfile(target string) Snapshot {
	m.mu.Lock()
	var prev *tunnelSession
	if m.session != nil && m.session.clusterID == target {
		prev = m.session
		m.session = nil
	}
	delete(m.profiles, target)
	if m.activeClusterID == target {
		m.activeClusterID = ""
		for id := range m.profiles {
			m.activeClusterID = id
			break
		}
	}
	snap := Snapshot{ActiveClusterID: m.activeClusterID, Profiles: sortedProfileSlice(m.profiles)}
	m.mu.Unlock()
	if prev != nil {
		prev.closeConn()
	}
	return snap
}

func resolveDeviceIdentity(requestedName string) (string, string) {
	host, err := os.Hostname()
	if err != nil || strings.TrimSpace(host) == "" {
		host = "Solir Desktop"
	}
	name := strings.TrimSpace(requestedName)
	if name == "" {
		name = host
	}
	var raw [6]byte
	if _, rErr := rand.Read(raw[:]); rErr != nil {
		return "solir-desktop", name
	}
	return "solir-" + hex.EncodeToString(raw[:]), name
}
