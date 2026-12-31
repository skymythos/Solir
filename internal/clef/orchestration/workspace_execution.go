package orchestration

import (
	"cmp"
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func WorkspaceOwnerID(s *clefpb.Session) string {
	return cmp.Or(s.GetWorkspaceId(), s.GetId())
}

func ResolveWorkspaceRoot(project *clefpb.Project, root, s *clefpb.Session, isolated func(string, string) (string, error)) (string, error) {
	if project == nil || root == nil || s == nil {
		return "", errors.New("workspace owner unavailable")
	}
	if s.Id != root.Id && (s.WorktreeMode != "linked" || s.WorktreePath != "" || s.Branch != "") {
		return "", errors.New("invalid workspace reference")
	}
	if root.Id == project.MainSessionId {
		if !originalRoot(root) {
			return "", errors.New("invalid original workspace")
		}
		return originalWorkspaceDir(project.Dir)
	}
	if !isolatedRoot(root) || root.Branch == "" {
		return "", errors.New("isolated workspace unavailable")
	}
	return isolated(project.Id, root.Id)
}

func isolatedRoot(root *clefpb.Session) bool {
	return root.WorkspaceId == root.Id && root.WorktreeMode == "worktree"
}

func originalRoot(root *clefpb.Session) bool {
	return root.WorkspaceId == "" && root.WorktreePath == "" && root.WorktreeMode != "linked" && root.WorktreeMode != "worktree"
}

func SelectedWrite(mode string, s *clefpb.Session) bool {
	return mode == "workspace" || (mode == "write" && s.GetWorkspaceId() != "" && s.GetParentSessionId() != "")
}

func originalWorkspaceDir(dir string) (string, error) {
	path, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	if !info.IsDir() || !filepath.IsAbs(dir) || path != filepath.Clean(dir) || path == filepath.Dir(path) || path == home {
		return "", errors.New("invalid original directory")
	}
	return path, nil
}

type WorkspaceWriters struct{ active sync.Map }

func (w *WorkspaceWriters) Busy(dir string) bool { _, ok := w.active.Load(dir); return ok }

func (w *WorkspaceWriters) Acquire(ctx context.Context, req *clefpb.SendPromptRequest, session func(string) *clefpb.Session, resolve func(*clefpb.Session) (string, error)) (func(), error) {
	s := session(req.SessionId)
	if !SelectedWrite(req.WorkspaceMode, s) {
		return nil, nil
	}
	dir, err := resolve(s)
	if err != nil {
		return nil, err
	}
	release, err := w.lockWorkspace(ctx, dir)
	if err != nil {
		return nil, err
	}
	current, err := resolve(session(req.SessionId))
	if err != nil || current != dir || ctx.Err() != nil {
		release()
		return nil, errors.Join(errors.New("workspace changed while waiting"), err, ctx.Err())
	}
	return release, nil
}

func (w *WorkspaceWriters) lockWorkspace(ctx context.Context, dir string) (func(), error) {
	done := make(chan struct{})
	for {
		active, busy := w.active.LoadOrStore(dir, done)
		if !busy {
			return func() { w.active.CompareAndDelete(dir, done); close(done) }, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-active.(chan struct{}):
		}
	}
}

func reviewCandidate(s *clefpb.Session, run *clefpb.TurnEvent) bool {
	return !s.SideChat && s.SshHostId == "" && localWorkspaceEnv(s.ExecutionEnv) && run.GetRunId() != ""
}

func (w *WorkspaceWriters) ReviewRun(root *clefpb.Session, members []*clefpb.Session, busy func(string) bool, lookup func(string) *clefpb.TurnEvent) *clefpb.TurnEvent {
	if w.Busy(root.WorktreePath) {
		return nil
	}
	selected := root
	for _, s := range members {
		if s.WorkspaceId != root.Id || s.WorktreeMode != "linked" || s.ParentSessionId != "" {
			continue
		}
		if busy(s.Id) || s.PendingApproval {
			return nil
		}
		if !reviewCandidate(s, lookup(s.Id)) {
			continue
		}
		if lookup(selected.Id).GetRunId() == "" || s.UpdatedAt > selected.UpdatedAt {
			selected = s
		}
	}
	return lookup(selected.Id)
}
