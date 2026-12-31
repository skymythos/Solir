package orchestration

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func CheckWorkspaceLocation(projectDir string, sess *clefpb.Session) error {
	dir := sess.GetWorktreePath()
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("worktree unavailable for session %q", sess.GetId())
	}
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil || (sess.GetBaselineRevision() != "" && resolved != dir) {
		return errors.New("isolated workspace path has changed")
	}
	root, err := filepath.EvalSymlinks(projectDir)
	if err != nil || WorkspaceRootsOverlap(resolved, root) {
		return errors.New("workspace overlaps the project root")
	}
	return nil
}

func WorkspaceRootsOverlap(a, b string) bool {
	return a == b || strings.HasPrefix(a, b+string(filepath.Separator)) || strings.HasPrefix(b, a+string(filepath.Separator))
}

func CheckWorkspaceRepository(dir, expected string) error {
	if dir != expected {
		return errors.New("workspace belongs to another thread")
	}
	gitDir, err := os.Lstat(filepath.Join(dir, ".git"))
	if err != nil || !gitDir.IsDir() {
		return errors.New("isolated repository unavailable")
	}
	return nil
}

func BindThreadWorkspace(sess, prepared *clefpb.Session, project *clefpb.Project) (*clefpb.Session, error) {
	if sess == nil || sess.GetArchived() || sess.GetWorktreePath() != "" || project == nil || project.GetArchived() {
		return nil, errors.New("thread changed during preparation")
	}
	updated := proto.CloneOf(sess)
	updated.WorktreeMode = prepared.GetWorktreeMode()
	updated.WorktreePath = prepared.GetWorktreePath()
	updated.Branch = prepared.GetBranch()
	updated.BaseCommit = prepared.GetBaseCommit()
	updated.OriginBranch = prepared.GetOriginBranch()
	updated.OriginHead = prepared.GetOriginHead()
	updated.BaselineRevision = prepared.GetBaselineRevision()
	updated.BaselineMode = prepared.GetBaselineMode()
	return updated, nil
}

func WorktreeReferences(sessions map[string]*clefpb.Session, projects map[string]*clefpb.Project) []string {
	var paths []string
	for _, sess := range sessions {
		if path := sess.GetWorktreePath(); path != "" {
			paths = append(paths, path)
		}
	}
	for _, proj := range projects {
		paths = append(paths, proj.GetDir())
		paths = append(paths, proj.GetDirs()...)
	}
	return paths
}

func PrivateWorkspaces(sessions map[string]*clefpb.Session, pid string) []*clefpb.Session {
	var candidates []*clefpb.Session
	for _, s := range sessions {
		if s.GetProjectId() == pid && s.GetBaselineRevision() != "" && !s.GetArchived() {
			candidates = append(candidates, s)
		}
	}
	return candidates
}
