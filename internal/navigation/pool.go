package navigation

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const workerLimit = 4
const idleLimit = 3 * time.Minute

var ErrBusy = errors.New("language servers are busy")

type identity struct{ project, root, key string }

type Pool struct {
	mu      sync.Mutex
	ctx     context.Context
	driver  sandbox.Driver
	home    string
	workers map[identity]*worker
}

type worker struct {
	ctx    context.Context
	stop   context.CancelFunc
	gate   chan struct{}
	users  int
	idle   *time.Timer
	last   time.Time
	client *client
}

func NewPool(ctx context.Context, driver sandbox.Driver, home string) *Pool {
	return &Pool{ctx: ctx, driver: driver, home: home, workers: make(map[identity]*worker)}
}

func (p *Pool) retire(id identity) {
	w := p.workers[id]
	if w == nil {
		return
	}
	delete(p.workers, id)
	if w.idle != nil {
		w.idle.Stop()
	}
	w.stop()
}

func (p *Pool) Stop(key string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for id := range p.workers {
		if key == "" || id.key == key {
			p.retire(id)
		}
	}
}

func (p *Pool) StopProject(project string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for id := range p.workers {
		if id.project == project {
			p.retire(id)
		}
	}
}

func (p *Pool) Active(key string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	for id, w := range p.workers {
		if id.key == key && w.ctx.Err() == nil {
			return true
		}
	}
	return false
}

func (p *Pool) Status(project, root, key string) (Result, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	w := p.workers[identity{project: project, root: root, key: key}]
	if w == nil || w.client == nil || w.ctx.Err() != nil {
		return Result{}, false
	}
	return w.client.status(), true
}

func (p *Pool) evict() error {
	if len(p.workers) < workerLimit {
		return nil
	}
	var candidate identity
	var last time.Time
	for id, w := range p.workers {
		if w.users == 0 && (last.IsZero() || w.last.Before(last)) {
			candidate = id
			last = w.last
		}
	}
	if last.IsZero() {
		return ErrBusy
	}
	p.retire(candidate)
	return nil
}

func (p *Pool) acquire(id identity) (*worker, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.ctx.Err() != nil {
		return nil, p.ctx.Err()
	}
	w := p.workers[id]
	if w == nil {
		if err := p.evict(); err != nil {
			return nil, err
		}
		lifetime, cancel := context.WithCancel(p.ctx)
		w = &worker{ctx: lifetime, stop: cancel, gate: make(chan struct{}, 1)}
		p.workers[id] = w
	}
	if w.idle != nil {
		w.idle.Stop()
	}
	w.users++
	return w, nil
}

func (p *Pool) release(id identity, w *worker) {
	p.mu.Lock()
	defer p.mu.Unlock()
	w.users--
	if p.workers[id] != w || w.users != 0 {
		return
	}
	if w.client == nil || w.ctx.Err() != nil {
		p.retire(id)
		return
	}
	w.last = time.Now()
	w.idle = time.AfterFunc(idleLimit, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.workers[id] == w && w.users == 0 && time.Since(w.last) >= idleLimit {
			p.retire(id)
		}
	})
}

func (p *Pool) forgetClient(id identity, w *worker, c *client) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.workers[id] != w || w.client != c {
		return
	}
	w.client = nil
	if w.users == 0 {
		p.retire(id)
	}
}

func (p *Pool) Run(ctx context.Context, server Server, in Request) (Result, error) {
	if !IsAction(in.Action) || Language(in.Path) != server.Language || !SafePath(in.Root, in.Path) {
		return Result{}, ErrUnsupported
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	canonical, err := filepath.EvalSymlinks(in.Root)
	if err != nil {
		return Result{}, ErrUnsupported
	}
	in.Root = canonical
	id := identity{project: in.Project, root: in.Root, key: server.Key}
	w, err := p.acquire(id)
	if err != nil {
		return Result{}, err
	}
	defer p.release(id, w)
	select {
	case <-ctx.Done():
		return Result{}, ctx.Err()
	case <-w.ctx.Done():
		return Result{}, ErrStopped
	case w.gate <- struct{}{}:
	}
	defer func() { <-w.gate }()
	return p.query(ctx, w, id, server, in)
}

func (p *Pool) query(ctx context.Context, w *worker, id identity, server Server, in Request) (Result, error) {
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	if w.ctx.Err() != nil {
		return Result{}, ErrStopped
	}
	c, err := p.clientFor(ctx, server, id, w)
	if err != nil {
		if ctx.Err() != nil {
			return Result{}, ctx.Err()
		}
		return Result{}, err
	}
	stop := context.AfterFunc(ctx, c.proc.Close)
	result, err := c.run(ctx, in)
	stop()
	if ctx.Err() != nil {
		err = ctx.Err()
	}
	if err != nil && !errors.Is(err, ErrUnsupported) {
		p.forgetClient(id, w, c)
		c.proc.Close()
	}
	return result, err
}

func (p *Pool) clientFor(ctx context.Context, server Server, id identity, w *worker) (*client, error) {
	p.mu.Lock()
	current := w.client
	p.mu.Unlock()
	if current != nil {
		return current, nil
	}
	app, err := server.command(p.home, id.root, p.driver)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c, err := open(ctx, w.ctx, id.root, app)
	if err != nil {
		return nil, err
	}
	p.mu.Lock()
	w.client = c
	p.mu.Unlock()
	go func() {
		<-c.quit
		p.forgetClient(id, w, c)
	}()
	return c, nil
}
