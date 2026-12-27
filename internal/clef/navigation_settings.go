package clef

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/navigation"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const (
	navigationSettingRemove   = "remove"
	navigationSettingGlobal   = "global"
	navigationSettingProject  = "project"
	navigationSettingLanguage = "language"
	navigationSettingRegister = "register"
	navigationSettingDiscover = "discover"
	navigationSettingList     = "list"
)

type navigationHost struct {
	mu       sync.Mutex
	pool     *navigation.Pool
	jobs     map[navigationJob]navigationFlight
	versions map[string]string
}

type navigationJob struct {
	peer *peerConn
	id   string
}

type navigationFlight struct {
	project, language string
	cancel            context.CancelFunc
}

func newNavigationHost(ctx context.Context, cfg GatewayConfig) *navigationHost {
	return &navigationHost{pool: navigation.NewPool(ctx, cfg.Driver, cfg.UserHome), jobs: make(map[navigationJob]navigationFlight), versions: make(map[string]string)}
}

type navigationOptions struct {
	Enabled         bool                `json:"enabled"`
	PausedProjects  []string            `json:"pausedProjects,omitempty"`
	PausedLanguages []string            `json:"pausedLanguages,omitempty"`
	Servers         []navigation.Server `json:"servers,omitempty"`
	Generation      uint64              `json:"generation"`
}

func (g *Gateway) readNavigationOptions() (navigationOptions, error) {
	options := navigationOptions{Enabled: true}
	err := readToolOptions(g.workbenchPath("navigation"), &options)
	return options, err
}

func (opts navigationOptions) paused(project, lang string) bool {
	return !opts.Enabled || slices.Contains(opts.PausedProjects, project) || slices.Contains(opts.PausedLanguages, lang)
}

func (opts navigationOptions) server(language string) navigation.Server {
	for _, s := range opts.Servers {
		if s.Language == language {
			return s
		}
	}
	return navigation.Server{}
}

func pausedItems(list []string, id string, enabled bool) []string {
	list = slices.DeleteFunc(list, func(value string) bool { return value == id })
	if !enabled {
		list = append(list, id)
	}
	return list
}

func (g *Gateway) serverLocation(path string) bool {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return false
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return false
	}
	folder, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return false
	}
	entry := filepath.Join(folder, filepath.Base(path))
	return g.outsideWorkspaces(path, entry, real)
}

func (g *Gateway) outsideWorkspaces(path, entry, real string) bool {
	inside := func(root string) bool {
		return workspaceRootsOverlap(path, root) || workspaceRootsOverlap(entry, root) || workspaceRootsOverlap(real, root)
	}
	if inside(g.cfg.SolirHome) || resolvedServerRoot(g.cfg.SolirHome, inside) {
		return false
	}
	for _, dir := range g.worktreeReferences() {
		if dir == "" || strings.HasPrefix(dir, g.cfg.SolirHome+string(filepath.Separator)) {
			continue
		}
		if inside(dir) || resolvedServerRoot(dir, inside) {
			return false
		}
	}
	return true
}

func resolvedServerRoot(dir string, inside func(string) bool) bool {
	real, err := filepath.EvalSymlinks(dir)
	return err == nil && real != dir && inside(real)
}

var errServerActive = errors.New("pause code navigation before removing an active server")

func (g *Gateway) changeServer(opts *navigationOptions, in *clefpb.NavigationSettingsRequest) error {
	lang := in.GetLanguage()
	old := opts.server(lang)
	if old.Key != "" && g.navigation.pool.Active(old.Key) {
		return errServerActive
	}
	if in.GetAction() == navigationSettingRemove {
		if old.Key == "" || in.GetServerKey() != old.Key {
			return navigation.ErrUnavailable
		}
		opts.Servers = slices.DeleteFunc(opts.Servers, func(s navigation.Server) bool { return s.Key == old.Key })
		return nil
	}
	if !g.serverLocation(in.GetPath()) {
		return navigation.ErrUnavailable
	}
	candidate, err := navigation.Register(lang, in.GetPath(), g.cfg.UserHome)
	if err != nil {
		return err
	}
	opts.Servers = slices.DeleteFunc(opts.Servers, func(s navigation.Server) bool { return s.Language == lang })
	opts.Servers = append(opts.Servers, candidate)
	return nil
}

func (g *Gateway) changeNavigation(opts *navigationOptions, in *clefpb.NavigationSettingsRequest) error {
	lang, pid, enabled := in.GetLanguage(), in.GetProjectId(), in.GetEnabled()
	switch in.GetAction() {
	case navigationSettingGlobal:
		opts.Enabled = enabled
	case navigationSettingProject:
		if pid == "" || g.projectSnapshot(pid) == nil {
			return protectedReview()
		}
		opts.PausedProjects = pausedItems(opts.PausedProjects, pid, enabled)
	case navigationSettingLanguage:
		if !navigation.Supported(lang) {
			return navigation.ErrUnsupported
		}
		opts.PausedLanguages = pausedItems(opts.PausedLanguages, lang, enabled)
	case navigationSettingRegister, navigationSettingRemove:
		if err := g.changeServer(opts, in); err != nil {
			return err
		}
	default:
		return navigation.ErrUnsupported
	}
	opts.Generation++
	return statefile.WriteJSON(g.workbenchPath("navigation"), *opts)
}

func (n *navigationHost) invalidate(in *clefpb.NavigationSettingsRequest, old navigation.Server) {
	match := func(job navigationFlight) bool { return job.language == in.GetLanguage() }
	switch in.GetAction() {
	case navigationSettingProject:
		n.pool.StopProject(in.GetProjectId())
		match = func(job navigationFlight) bool { return job.project == in.GetProjectId() }
	case navigationSettingGlobal:
		n.pool.Stop("")
		match = func(navigationFlight) bool { return true }
	default:
		if old.Key != "" {
			n.pool.Stop(old.Key)
			delete(n.versions, old.Key)
		}
	}
	for _, job := range n.jobs {
		if match(job) {
			job.cancel()
		}
	}
}

func (g *Gateway) languageServer(s navigation.Server) *clefpb.LanguageServer {
	if s.Name == "" {
		return nil
	}
	n := g.navigation
	return &clefpb.LanguageServer{Language: s.Language, Name: s.Name, Path: s.Path, Key: s.Key, Version: n.versions[s.Key], Available: s.Available(g.cfg.UserHome), MissingRuntime: s.MissingRuntime(g.cfg.UserHome), Active: n.pool.Active(s.Key)}
}

func (g *Gateway) opNavigationSettings(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, protectedReview()
	}
	var in clefpb.NavigationSettingsRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	g.navigation.mu.Lock()
	defer g.navigation.mu.Unlock()
	opts, err := g.readNavigationOptions()
	if err != nil {
		return nil, err
	}
	var candidates []*clefpb.LanguageServer
	switch in.GetAction() {
	case navigationSettingDiscover:
		for _, candidate := range navigation.Candidates(in.GetLanguage(), g.cfg.UserHome) {
			if g.serverLocation(candidate.Path) {
				candidates = append(candidates, g.languageServer(candidate))
			}
		}
	case navigationSettingList:
	default:
		old := opts.server(in.GetLanguage())
		if err := g.changeNavigation(&opts, &in); err != nil {
			return nil, err
		}
		g.navigation.invalidate(&in, old)
	}
	out := &clefpb.NavigationSettingsResponse{Enabled: opts.Enabled, PausedProjects: opts.PausedProjects, PausedLanguages: opts.PausedLanguages, Generation: opts.Generation, Candidates: candidates}
	for _, s := range opts.Servers {
		out.Servers = append(out.Servers, g.languageServer(s))
	}
	return out, nil
}
