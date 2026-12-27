package connector

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/SkyMythos-ai/skybot/internal/ws"
)

const (
	methodRemoteEventsSubscribe = "remote.events.subscribe"
	frameRPCRequest             = "rpc_request"
	frameWorkspacesSync         = "workspaces_sync"
	frameRemoteEvent            = "remote_event"
)

const (
	frameDeviceRPCResponse = "device_rpc_response"
	frameDeviceRPCRequest  = "device_rpc_request"
)

type tunnelSession struct {
	clusterID string
	ws        *websocket.Conn
	pendMu    sync.Mutex
	pending   map[string]chan Frame
	closed    chan struct{}
	closeOnce sync.Once
}

func (s *tunnelSession) closeConn() {
	s.closeOnce.Do(func() {
		close(s.closed)
		if err := s.ws.CloseNow(); err != nil {
			_ = err
		}
		s.failAllPending("connector tunnel closed")
	})
}

func (s *tunnelSession) failAllPending(msg string) {
	s.pendMu.Lock()
	defer s.pendMu.Unlock()
	for id, ch := range s.pending {
		ch <- Frame{Type: frameDeviceRPCResponse, ID: id, Error: &RPCError{Code: "offline", Message: msg}}
		delete(s.pending, id)
	}
}

func (m *Manager) CallRemoteRPC(ctx context.Context, clusterID, method string, params any) (json.RawMessage, error) {
	target := m.resolveTargetClusterID(clusterID)
	m.mu.RLock()
	sess := m.session
	m.mu.RUnlock()
	if sess == nil || (target != "" && sess.clusterID != target) {
		return nil, ErrOffline
	}
	rawParams, err := marshalOptionalJSON(params)
	if err != nil {
		return nil, err
	}
	id := fmt.Sprintf("dev-%d", m.seq.Add(1))
	ch := make(chan Frame, 1)
	sess.pendMu.Lock()
	sess.pending[id] = ch
	sess.pendMu.Unlock()
	defer removePendingRPC(sess, id)

	payload, err := json.Marshal(Frame{Type: frameDeviceRPCRequest, ID: id, Method: method, Params: rawParams})
	if err != nil {
		return nil, err
	}
	if err := sess.ws.Write(ctx, websocket.MessageText, payload); err != nil {
		return nil, ErrOffline
	}
	select {
	case resp := <-ch:
		if resp.Error != nil {
			return nil, resp.Error
		}
		return resp.Result, nil
	case <-sess.closed:
		return nil, ErrOffline
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (m *Manager) SubscribeRemoteEvents(
	ctx context.Context,
	clusterID string,
	workspaceID string,
	conversationID string,
	afterCursor uint64,
) (string, []RemoteWorkspaceEvent, error) {
	raw, err := m.CallRemoteRPC(ctx, clusterID, methodRemoteEventsSubscribe, struct {
		WorkspaceID    string `json:"workspaceId,omitempty"`
		ConversationID string `json:"conversationId"`
		AfterCursor    uint64 `json:"afterCursor"`
	}{WorkspaceID: workspaceID, ConversationID: conversationID, AfterCursor: afterCursor})
	if err != nil {
		return "", nil, err
	}
	var res struct {
		SubscriptionID string                 `json:"subscriptionId"`
		Backlog        []RemoteWorkspaceEvent `json:"backlog"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", nil, err
	}
	return res.SubscriptionID, res.Backlog, nil
}

func (m *Manager) tunnelLoop() {
	defer m.wg.Done()
	backoff := time.Second
	for {
		if m.ctx.Err() != nil {
			return
		}
		clusterID, profile, token := m.activeTunnelTarget()
		if clusterID == "" || !profile.Paired || token == "" {
			waitForReconnect(m.ctx, m.wakeCh, 0)
			backoff = time.Second
			continue
		}
		connectedAt := time.Now()
		m.runTunnelOnce(clusterID, profile.EndpointURL, token)
		if time.Since(connectedAt) > reconnectResetWindow {
			backoff = time.Second
		} else {
			backoff = min(backoff*reconnectMultiplier, maxReconnectDelay)
		}
		waitForReconnect(m.ctx, m.wakeCh, backoff)
	}
}

func (m *Manager) activeTunnelTarget() (string, ClusterProfile, string) {
	m.mu.RLock()
	cid := m.activeClusterID
	profile := cloneProfile(m.profiles[cid])
	m.mu.RUnlock()
	if cid == "" || !profile.Paired || m.cfg.GetSecret == nil {
		return "", ClusterProfile{}, ""
	}
	token, ok := m.cfg.GetSecret(ClusterSecretKey(cid))
	if !ok || strings.TrimSpace(token) == "" {
		return "", ClusterProfile{}, ""
	}
	return cid, profile, token
}

func (m *Manager) runTunnelOnce(clusterID, endpointURL, token string) {
	tunnelURL, err := TunnelURLForEndpoint(endpointURL, "/connector/v1/tunnel")
	if err != nil {
		m.setClusterState(clusterID, StateOffline, err.Error())
		return
	}
	m.setClusterState(clusterID, StateConnecting, "")
	headers := http.Header{"Authorization": {"Bearer " + strings.TrimSpace(token)}}
	conn, status, err := ws.Dial(m.ctx, tunnelURL, headers, nil)
	if err != nil {
		state := StateOffline
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			state = StateAuthError
		}
		m.setClusterState(clusterID, state, err.Error())
		return
	}

	sess := &tunnelSession{
		clusterID: clusterID,
		ws:        conn,
		pending:   make(map[string]chan Frame),
		closed:    make(chan struct{}),
	}
	m.mu.Lock()
	if m.activeClusterID != clusterID {
		m.mu.Unlock()
		sess.closeConn()
		return
	}
	m.session = sess
	m.mu.Unlock()

	m.setClusterState(clusterID, StateOnline, "")
	m.wg.Go(func() {
		m.fetchInitialRemoteStatus(clusterID)
		if m.cfg.OnTunnelOnline != nil {
			m.cfg.OnTunnelOnline(clusterID)
		}
	})
	m.serveSessionFrames(sess)

	m.mu.Lock()
	if m.session == sess {
		m.session = nil
	}
	m.mu.Unlock()
	sess.closeConn()
	m.setClusterStateIfOnline(clusterID, StateOffline)
}

func (m *Manager) serveSessionFrames(sess *tunnelSession) {
	hbDone := make(chan struct{})
	defer close(hbDone)
	m.wg.Go(func() {
		m.heartbeatLoop(sess, hbDone)
	})
	for {
		_, raw, err := sess.ws.Read(m.ctx)
		if err != nil {
			return
		}
		var frame Frame
		if uErr := json.Unmarshal(raw, &frame); uErr != nil {
			continue
		}
		m.dispatchSessionFrame(sess, frame)
	}
}

func (m *Manager) dispatchSessionFrame(sess *tunnelSession, frame Frame) {
	switch frame.Type {
	case frameRPCRequest:
		m.wg.Go(func() {
			m.replyIncomingRPC(sess, frame)
		})
	case frameDeviceRPCResponse:
		deliverPendingRPC(sess, frame)
	case frameWorkspacesSync:
		m.applySyncedDirectories(sess.clusterID, frame.Revision, frame.Dirs)
	case frameRemoteEvent:
		m.forwardRemoteEvent(sess.clusterID, frame.Event)
	}
}

func (m *Manager) replyIncomingRPC(sess *tunnelSession, frame Frame) {
	resp := m.handleDeviceRPCRequest(m.ctx, frame)
	payload, err := json.Marshal(resp)
	if err != nil {
		return
	}
	writeCtx, cancel := rpcReplyBudget.bind(m.ctx)
	defer cancel()
	if wErr := sess.ws.Write(writeCtx, websocket.MessageText, payload); wErr != nil {
		_ = wErr
	}
}

func (m *Manager) forwardRemoteEvent(clusterID string, raw json.RawMessage) {
	if m.cfg.OnRemoteEvent == nil || len(raw) == 0 {
		return
	}
	var ev RemoteWorkspaceEvent
	if err := json.Unmarshal(raw, &ev); err != nil {
		return
	}
	m.cfg.OnRemoteEvent(clusterID, ev)
}

func (m *Manager) heartbeatLoop(sess *tunnelSession, done <-chan struct{}) {
	ticker := time.NewTicker(heartbeatInterval)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-sess.closed:
			return
		case <-m.ctx.Done():
			return
		case <-ticker.C:
			hbPayload := m.marshalHeartbeatPayload(sess.clusterID)
			writeCtx, cancel := heartbeatWriteBudget.bind(m.ctx)
			err := sess.ws.Write(writeCtx, websocket.MessageText, hbPayload)
			cancel()
			if err != nil {
				sess.closeConn()
				return
			}
		}
	}
}

func (m *Manager) marshalHeartbeatPayload(clusterID string) []byte {
	m.mu.RLock()
	p := m.profiles[clusterID]
	m.mu.RUnlock()
	caps := m.resolvedCapabilities(p.Capabilities)
	raw, err := json.Marshal(struct {
		Type         string             `json:"type"`
		Capabilities DeviceCapabilities `json:"capabilities"`
	}{
		Type:         "heartbeat",
		Capabilities: caps,
	})
	if err != nil {
		return []byte(`{"type":"heartbeat"}`)
	}
	return raw
}

func (m *Manager) resolvedCapabilities(cur DeviceCapabilities) DeviceCapabilities {
	mode := strings.TrimSpace(cur.BrowserMode)
	if mode != BrowserModeAttach {
		mode = BrowserModeIsolated
	}
	return DeviceCapabilities{
		BrowserMode:            mode,
		DesktopVSCodeAvailable: cur.DesktopVSCodeAvailable || m.cfg.DesktopVSCodeAvailable,
		VSCodeWebAvailable:     cur.VSCodeWebAvailable,
		VSCodeWebSource:        cur.VSCodeWebSource,
	}
}

func waitForReconnect(ctx context.Context, wake <-chan struct{}, delay time.Duration) {
	var retry <-chan time.Time
	if delay > 0 {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		retry = timer.C
	}
	select {
	case <-ctx.Done():
	case <-wake:
	case <-retry:
	}
}

func removePendingRPC(sess *tunnelSession, id string) {
	sess.pendMu.Lock()
	delete(sess.pending, id)
	sess.pendMu.Unlock()
}

func deliverPendingRPC(sess *tunnelSession, frame Frame) {
	sess.pendMu.Lock()
	ch, ok := sess.pending[frame.ID]
	if ok {
		delete(sess.pending, frame.ID)
	}
	sess.pendMu.Unlock()
	if ok {
		ch <- frame
	}
}

func marshalOptionalJSON(v any) (json.RawMessage, error) {
	if v == nil {
		return json.RawMessage(`{}`), nil
	}
	return json.Marshal(v)
}
