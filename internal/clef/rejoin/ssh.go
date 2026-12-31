package rejoin

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clefclient"
)

type SSHPeers struct {
	mu        sync.Mutex
	clients   map[string]*clefclient.Client
	terminals map[string]string
	closed    bool
}

func (p *SSHPeers) Close() {
	p.mu.Lock()
	p.closed = true
	clients := p.clients
	p.clients = nil
	p.terminals = nil
	p.mu.Unlock()
	for _, c := range clients {
		closeSSHClient(c)
	}
}

func closeSSHClient(c *clefclient.Client) {
	if err := c.Close(); err != nil {
		slog.Debug("close ssh clef client", "err", err)
	}
}

func (p *SSHPeers) Client(host string) *clefclient.Client {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.connected(host)
}

func (p *SSHPeers) connected(host string) *clefclient.Client {
	client := p.clients[host]
	if client == nil {
		return nil
	}
	select {
	case <-client.Done():
		delete(p.clients, host)
		return nil
	default:
		return client
	}
}

func (p *SSHPeers) Dial(ctx context.Context, host, socket string, delta func(*clefpb.SyncDelta), chunk func(string, []byte)) (*clefclient.Client, error) {
	client, err := clefclient.Dial(ctx, socket, "", clefclient.Handlers{OnSyncDelta: delta, OnPTYChunk: chunk})
	if err != nil {
		return nil, fmt.Errorf("dial remote solird on ssh host %s: %w", host, err)
	}
	if err := client.SendSyncHello("", nil); err != nil {
		closeSSHClient(client)
		return nil, fmt.Errorf("send sync hello to ssh host %s: %w", host, err)
	}
	current, err := p.register(host, client)
	if current != client {
		closeSSHClient(client)
	}
	return current, err
}

func (p *SSHPeers) register(host string, client *clefclient.Client) (*clefclient.Client, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil, errors.New("ssh peers closed")
	}
	if current := p.connected(host); current != nil {
		return current, nil
	}
	if p.clients == nil {
		p.clients = make(map[string]*clefclient.Client)
	}
	p.clients[host] = client
	return client, nil
}

func (p *SSHPeers) TerminalsBusy() bool {
	if !p.mu.TryLock() {
		return true
	}
	defer p.mu.Unlock()
	return len(p.terminals) > 0
}

func (p *SSHPeers) RegisterPTY(id, host string) {
	id, host = strings.TrimSpace(id), strings.TrimSpace(host)
	if id == "" || host == "" {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return
	}
	if p.terminals == nil {
		p.terminals = make(map[string]string)
	}
	p.terminals[id] = host
}

func (p *SSHPeers) PTYHost(id string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.terminals[strings.TrimSpace(id)]
}

func (p *SSHPeers) DeletePTY(id string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.terminals, strings.TrimSpace(id))
}
