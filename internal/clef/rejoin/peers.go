package rejoin

import (
	"context"
	"errors"
	"slices"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type PeerContext struct {
	Principal       auth.Principal
	DevicePubKeyHex string
	Transport       string
	PeerPID         int
}

func (p PeerContext) IsDesktop() bool {
	return p.Transport == "unix-socket" && p.Principal.Kind == "local" && p.DevicePubKeyHex != ""
}

type Peers[C any] struct {
	mu      sync.RWMutex
	active  map[*C]PeerContext
	desktop PeerContext
	changed chan struct{}
}

func (p *Peers[C]) Add(conn *C) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.active == nil {
		p.active = make(map[*C]PeerContext)
	}
	p.active[conn] = PeerContext{}
}

func (p *Peers[C]) Remove(conn *C) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.active, conn)
}

func (p *Peers[C]) Snapshot() []*C {
	p.mu.RLock()
	defer p.mu.RUnlock()
	out := make([]*C, 0, len(p.active))
	for conn := range p.active {
		out = append(out, conn)
	}
	return out
}

func (p *Peers[C]) Any() *C {
	p.mu.RLock()
	defer p.mu.RUnlock()
	for conn := range p.active {
		return conn
	}
	return nil
}

func (p *Peers[C]) Ready(conn *C, peer PeerContext, hello *clefpb.SyncHello) {
	if !peer.IsDesktop() || hello.GetClientPlatform() != "stave" || hello.GetDevicePublicKeyHex() != peer.DevicePubKeyHex {
		return
	}
	if !slices.ContainsFunc(hello.GetCursors(), func(cursor *clefpb.SyncCursor) bool { return cursor.GetTopic() == clefpb.SyncTopic_SYNC_TOPIC_SESSIONS }) {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if known, ok := p.active[conn]; !ok || known.IsDesktop() {
		return
	}
	p.active[conn] = peer
	if !p.desktop.IsDesktop() {
		p.desktop = peer
	}
	if p.changed != nil {
		close(p.changed)
		p.changed = nil
	}
}

func (p *Peers[C]) readyLocked(identity PeerContext) *C {
	for conn, peer := range p.active {
		if peer.IsDesktop() && peer.Principal == identity.Principal && peer.DevicePubKeyHex == identity.DevicePubKeyHex {
			return conn
		}
	}
	return nil
}

type Route[C any] struct {
	Conn    *C
	Desktop PeerContext
}

func (p *Peers[C]) Domain() Route[C] {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return Route[C]{Conn: p.readyLocked(p.desktop), Desktop: p.desktop}
}

func (p *Peers[C]) wait(ctx context.Context, identity PeerContext) (*C, error) {
	for {
		p.mu.Lock()
		if conn := p.readyLocked(identity); conn != nil {
			p.mu.Unlock()
			return conn, nil
		}
		if p.changed == nil {
			p.changed = make(chan struct{})
		}
		changed := p.changed
		p.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-changed:
		}
	}
}

func (p *Peers[C]) Call(ctx context.Context, route Route[C], call func(*C) ([]byte, error)) ([]byte, error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if route.Conn == nil {
			conn, err := p.wait(ctx, route.Desktop)
			if err != nil {
				return nil, err
			}
			route.Conn = conn
		}
		raw, err := call(route.Conn)
		if !errors.Is(err, errDetached) {
			return raw, err
		}
		route.Conn = nil
	}
}
