package projects

import (
	"path/filepath"
	"strings"
	"sync"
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
	safe := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, projectID)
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
