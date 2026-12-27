package remote

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type preparedTunnel struct {
	tunnel  *activeTunnel
	waitFn  func() error
	cleanup func()
	stderr  *sandbox.OutputBuffer
}

type Manager struct {
	solirHome string
	storePath string
	userHome  string
	driver    sandbox.Driver
	layout    *sandbox.SandboxLayout
	sshBinary string
	now       func() time.Time

	mu         sync.RWMutex
	closed     bool
	hosts      map[string]*clefpb.SshHostProfile
	tunnels    map[string]*activeTunnel
	connecting map[string]bool
}

func (m *Manager) beginConnect(hostID string) (*clefpb.SshHostProfile, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.closed {
		return nil, false, errors.New("ssh host manager is closed")
	}
	host, exists := m.hosts[hostID]
	if !exists {
		return nil, false, fmt.Errorf("ssh host %q not found", hostID)
	}
	if m.tunnels[hostID] != nil {
		return proto.CloneOf(host), true, nil
	}
	if m.connecting[hostID] {
		return nil, false, fmt.Errorf("ssh host %q connection already in progress", hostID)
	}
	m.connecting[hostID] = true
	host.State = StateConnecting
	host.LastError = ""
	return proto.CloneOf(host), false, nil
}

func (m *Manager) failConnect(hostID string, connectErr error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	delete(m.connecting, hostID)
	host, exists := m.hosts[hostID]
	if !exists || m.tunnels[hostID] != nil {
		return
	}
	host.State = StateError
	host.LocalTunnelSocket = ""
	if connectErr != nil {
		host.LastError = connectErr.Error()
	}
}

func (m *Manager) finishConnect(hostID string, prep *preparedTunnel) (*clefpb.SshHostProfile, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	delete(m.connecting, hostID)
	if m.closed {
		return nil, errors.New("ssh host manager is closed")
	}
	host, exists := m.hosts[hostID]
	if !exists {
		return nil, fmt.Errorf("ssh host %q was deleted during connect", hostID)
	}
	prevConnectedAt := host.LastConnectedAt
	host.State = StateConnected
	host.LocalTunnelSocket = prep.tunnel.localSocket
	host.LastError = ""
	host.LastConnectedAt = m.now().UTC().Format(time.RFC3339)
	if err := m.saveLocked(); err != nil {
		host.LastConnectedAt = prevConnectedAt
		return nil, err
	}
	m.tunnels[hostID] = prep.tunnel
	go m.watchTunnel(prep.tunnel, prep.waitFn, prep.cleanup, prep.stderr)
	return proto.CloneOf(host), nil
}

func (p *preparedTunnel) abort() error {
	p.tunnel.cancel()
	waitErr := p.waitFn()
	if p.cleanup != nil {
		p.cleanup()
	}
	rmErr := removeSocketIfPresent(p.tunnel.localSocket)
	if rmErr != nil {
		return rmErr
	}
	return waitErr
}

func (m *Manager) watchTunnel(
	tunnel *activeTunnel,
	waitFn func() error,
	cleanup func(),
	stderr *sandbox.OutputBuffer,
) {
	defer close(tunnel.done)
	defer tunnel.cancel()

	waitErr := waitFn()
	if cleanup != nil {
		cleanup()
	}
	rmErr := removeSocketIfPresent(tunnel.localSocket)
	m.recordTunnelExit(tunnel, waitErr, rmErr, stderr)
}

func (m *Manager) recordTunnelExit(tunnel *activeTunnel, waitErr, rmErr error, stderr *sandbox.OutputBuffer) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.tunnels[tunnel.hostID] != tunnel {
		return
	}
	delete(m.tunnels, tunnel.hostID)
	host, exists := m.hosts[tunnel.hostID]
	if !exists {
		return
	}
	host.LocalTunnelSocket = ""
	if waitErr != nil {
		host.State = StateError
		host.LastError = formatTunnelExitError(waitErr, stderr)
		return
	}
	if rmErr != nil {
		host.State = StateError
		host.LastError = rmErr.Error()
		return
	}
	host.State = StateDisconnected
	host.LastError = ""
}

func formatTunnelExitError(waitErr error, stderr *sandbox.OutputBuffer) string {
	if stderr == nil {
		return waitErr.Error()
	}
	msg := strings.TrimSpace(stderr.String())
	if msg == "" {
		return waitErr.Error()
	}
	return fmt.Sprintf("%v: %s", waitErr, msg)
}

func removeSocketIfPresent(path string) error {
	if strings.TrimSpace(path) == "" {
		return nil
	}
	err := os.Remove(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
