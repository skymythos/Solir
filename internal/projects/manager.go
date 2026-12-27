package projects

import (
	"path/filepath"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/identifier"
)

type Manager struct {
	home           string
	resolveDir     func(projectID, sessionID string) (string, error)
	mu             sync.Mutex
	knowledgeLocks map[string]*sync.Mutex
}

func NewManager(home string, resolveDir func(string, string) (string, error)) *Manager {
	return &Manager{home: home, resolveDir: resolveDir, knowledgeLocks: make(map[string]*sync.Mutex)}
}

func (m *Manager) knowledgeLock(projectID string) *sync.Mutex {
	dir := m.projectDir(projectID)
	m.mu.Lock()
	defer m.mu.Unlock()
	lock := m.knowledgeLocks[dir]
	if lock == nil {
		lock = new(sync.Mutex)
		m.knowledgeLocks[dir] = lock
	}
	return lock
}

func (m *Manager) projectDir(projectID string) string {
	safe := identifier.Segment(projectID, '_')
	if safe == "" {
		safe = "default"
	}
	return filepath.Join(m.home, "projects", safe)
}

func (m *Manager) memoryPath(projectID string) string {
	return filepath.Join(m.projectDir(projectID), "memory.md")
}

func (m *Manager) workspaceScopeDir(projectID, scope string) string {
	return filepath.Join(m.projectDir(projectID), "workspace", scope)
}
