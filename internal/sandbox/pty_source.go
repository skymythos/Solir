package sandbox

import (
	"context"
	"errors"
)

const (
	promptReady uint32 = iota
	promptUsed
	promptReplaced
)

var ErrPTYIsolation = errors.New("linked terminals require operating system isolation")

const PtyLinkedOutput PtyProfile = "linked_output"

type PtySource struct {
	OwnerID  string
	Replaces string
	Key      string
}

func (s *ptySession) outputProfile() PtyProfile {
	if s.source.Key != "" {
		return PtyLinkedOutput
	}
	return s.profile
}

func (s *ptySession) acceptInput() bool {
	return s.prompt.CompareAndSwap(promptReady, promptUsed) || s.prompt.Load() == promptUsed
}

func (m *PTYManager) ReplacePrompt(ctx context.Context, id string, in PtySpawnInput) (PtySessionInfo, error) {
	old := m.sandboxed.get(id)
	if !samePromptOwner(old, in) {
		return PtySessionInfo{}, ErrPTYNotFound
	}
	if !old.running.Load() || old.prompt.Load() != promptReady {
		return PtySessionInfo{}, ErrPTYWriteDenied
	}
	if old.source.Key == in.Source.Key && old.cwd == in.Cwd {
		return old.confirmPrompt(ctx)
	}
	in.selectingSource = true
	in.Source.Replaces = id
	next, err := m.Spawn(ctx, in)
	if err != nil {
		return PtySessionInfo{}, err
	}
	if ctx.Err() != nil || m.sandboxed.get(id) != old || !old.running.Load() || !old.prompt.CompareAndSwap(promptReady, promptReplaced) {
		_, killErr := m.Kill(next.SessionID)
		return PtySessionInfo{}, errors.Join(ErrPTYWriteDenied, killErr)
	}
	old.terminate()
	return next, nil
}

func (s *ptySession) confirmPrompt(ctx context.Context) (PtySessionInfo, error) {
	if ctx.Err() != nil || !s.prompt.CompareAndSwap(promptReady, promptUsed) {
		return PtySessionInfo{}, ErrPTYWriteDenied
	}
	return s.snapshot(), nil
}

func samePromptOwner(old *ptySession, in PtySpawnInput) bool {
	return old != nil && in.Source.OwnerID != "" && old.source.OwnerID == in.Source.OwnerID && old.projectID == in.ProjectID && in.Profile == PtyProfileSandboxed && in.SessionID == ""
}
