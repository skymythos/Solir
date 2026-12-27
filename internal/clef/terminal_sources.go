package clef

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const (
	maxTerminalFolderBytes = 4096
	shortBranchRunes       = 14
	linkedSourceLimit      = 31
)

const (
	terminalSourceList    = "list"
	terminalSourceRefresh = "refresh"
	terminalSourceAdd     = "add"
	terminalSourceRemove  = "remove"
)

type linkedDirectory struct {
	ID     string `json:"id"`
	Folder string `json:"folder,omitempty"`
	Key    string `json:"key"`
}

type terminalDirectories struct {
	Generation uint64            `json:"generation"`
	Linked     []linkedDirectory `json:"linked"`
}

func terminalFolder(root, folder string) (string, error) {
	if folder == "" {
		return root, nil
	}
	if !fs.ValidPath(folder) || strings.ContainsAny(folder, "\\\x00\t\r\n") || len(folder) > maxTerminalFolderBytes || strings.TrimSpace(folder) != folder {
		return "", protectedReview()
	}
	if !visibleTerminalFolder(folder) {
		return "", protectedReview()
	}
	dir := filepath.Join(root, filepath.FromSlash(folder))
	real, err := filepath.EvalSymlinks(dir)
	if err != nil || real != dir {
		return "", protectedReview()
	}
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return "", protectedReview()
	}
	return dir, nil
}

func terminalDirectoryLabel(project *clefpb.Project, sess *clefpb.Session) (string, string) {
	name := filepath.Base(project.GetDir())
	if name == "" || name == "." {
		name = project.GetName()
	}
	detail := []string{}
	if project.GetName() != "" && !strings.EqualFold(name, project.GetName()) {
		detail = append(detail, project.GetName())
	}
	if sess.GetTitle() != "" {
		detail = append(detail, sess.GetTitle())
	}
	branch := strings.TrimPrefix(sess.GetBranch(), "feature/")
	if strings.HasPrefix(branch, "solir-") && len([]rune(branch)) > shortBranchRunes {
		branch = string([]rune(branch)[:shortBranchRunes])
	}
	if branch != "" {
		detail = append(detail, branch)
	}
	return name, strings.Join(detail, " · ")
}

func (g *Gateway) terminalDirectory(owner *clefpb.Session, id, folder string) (*clefpb.TerminalSource, error) {
	sess := owner
	if id != owner.GetId() {
		if folder != "" {
			return nil, protectedReview()
		}
		other, err := g.localToolCopy(g.sessionSnapshot(id).GetProjectId(), id)
		if err != nil {
			return nil, err
		}
		if workspaceRootsOverlap(owner.GetWorktreePath(), other.GetWorktreePath()) {
			return nil, protectedReview()
		}
		sess = other
	}
	dir, err := terminalFolder(sess.GetWorktreePath(), folder)
	if err != nil {
		return nil, err
	}
	if err := sandbox.ValidateGrantPath(dir, g.cfg.UserHome); err != nil {
		return nil, err
	}
	project := g.projectSnapshot(sess.GetProjectId())
	name, detail := terminalDirectoryLabel(project, sess)
	if folder != "" {
		detail = name + " / " + folder
		name = filepath.Base(dir)
	}
	key := ""
	if id != owner.GetId() || folder != "" {
		key = workbenchKey(id, folder, sess.GetBaselineRevision(), dir)
	}
	return &clefpb.TerminalSource{Key: key, Cwd: dir, SessionId: id, Name: name, Detail: detail, Folder: folder}, nil
}

func (g *Gateway) terminalOptions(owner *clefpb.Session) string {
	key := workbenchKey(owner.GetProjectId(), owner.GetId(), owner.GetBaselineRevision())
	return g.workbenchPath("sources-" + key)
}

func (g *Gateway) updateDirectories(owner *clefpb.Session, in *clefpb.TerminalSourcesRequest) (terminalDirectories, error) {
	var current terminalDirectories
	path := g.terminalOptions(owner)
	if err := readToolOptions(path, &current); err != nil {
		return current, err
	}
	switch in.GetAction() {
	case terminalSourceList, terminalSourceRefresh:
		return current, nil
	case terminalSourceAdd:
		dir, err := g.terminalDirectory(owner, in.GetSourceId(), in.GetFolder())
		if err != nil {
			return current, err
		}
		if dir.GetKey() == "" || slices.ContainsFunc(current.Linked, func(d linkedDirectory) bool { return d.Key == dir.GetKey() }) {
			return current, nil
		}
		if len(current.Linked) >= linkedSourceLimit {
			current.Linked = slices.DeleteFunc(current.Linked, func(link linkedDirectory) bool {
				verified, err := g.terminalDirectory(owner, link.ID, link.Folder)
				return err != nil || verified.GetKey() != link.Key
			})
		}
		if len(current.Linked) >= linkedSourceLimit {
			return current, errors.New("terminal source limit reached")
		}
		current.Linked = append(current.Linked, linkedDirectory{ID: dir.GetSessionId(), Folder: dir.GetFolder(), Key: dir.GetKey()})
	case terminalSourceRemove:
		current.Linked = slices.DeleteFunc(current.Linked, func(d linkedDirectory) bool { return d.Key == in.GetSourceId() })
	default:
		return current, protectedReview()
	}
	current.Generation++
	return current, statefile.WriteJSON(path, current)
}

func (g *Gateway) sourceCandidates(owner *clefpb.Session, linked map[string]bool) []*clefpb.TerminalSource {
	g.stateMu.RLock()
	ids := make([]string, 0)
	for id, session := range g.sessionsMeta {
		if linked[id] || !hasReviewBaseline(session) || session.GetArchived() {
			continue
		}
		ids = append(ids, id)
	}
	g.stateMu.RUnlock()
	available := make([]*clefpb.TerminalSource, 0, len(ids))
	for _, id := range ids {
		dir, err := g.terminalDirectory(owner, id, "")
		if err != nil {
			continue
		}
		dir.Key = ""
		available = append(available, dir)
	}
	slices.SortFunc(available, func(a, b *clefpb.TerminalSource) int {
		return strings.Compare(a.GetName()+"\x00"+a.GetDetail()+"\x00"+a.GetSessionId(), b.GetName()+"\x00"+b.GetDetail()+"\x00"+b.GetSessionId())
	})
	return available
}

func (g *Gateway) opTerminalSources(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, protectedReview()
	}
	var in clefpb.TerminalSourcesRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	g.terminalSourcesMu.Lock()
	defer g.terminalSourcesMu.Unlock()
	owner, err := g.localToolCopy(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	primary, err := g.terminalDirectory(owner, owner.GetId(), "")
	if err != nil {
		return nil, err
	}
	entries, err := g.updateDirectories(owner, &in)
	if err != nil {
		return nil, err
	}
	out := &clefpb.TerminalSourcesResponse{Generation: entries.Generation, Roots: []*clefpb.TerminalSource{primary}}
	linked := map[string]bool{owner.GetId(): true}
	for _, link := range entries.Linked {
		dir, err := g.terminalDirectory(owner, link.ID, link.Folder)
		if err != nil || dir.GetKey() != link.Key {
			continue
		}
		linked[link.ID] = true
		out.Roots = append(out.Roots, dir)
	}
	if in.GetAction() != terminalSourceRefresh {
		out.Available = g.sourceCandidates(owner, linked)
	}
	return out, nil
}

func (g *Gateway) selectedTerminalDirectory(in *clefpb.PtySpawnRequest) (string, error) {
	owner, err := g.localToolCopy(in.GetProjectId(), in.GetOwnerSessionId())
	if err != nil {
		return "", err
	}
	key := in.GetSourceKey()
	if key == "" && owner.GetWorktreePath() == in.GetCwd() {
		return owner.GetWorktreePath(), nil
	}
	dir, err := g.checkedSource(owner, key)
	if err != nil || dir.GetCwd() != in.GetCwd() {
		return "", protectedReview()
	}
	return dir.GetCwd(), nil
}

func (g *Gateway) spawnTerminalSource(ctx context.Context, conn *peerConn, in *clefpb.PtySpawnRequest) (proto.Message, error) {
	if !localToolUser(conn) || g.pty == nil || in.GetSessionId() != "" || in.GetProfile() != clefpb.PtyProfile_PTY_PROFILE_SANDBOXED || in.GetShell() != "" || len(in.GetArgs()) != 0 {
		return nil, protectedReview()
	}
	g.terminalSourcesMu.Lock()
	defer g.terminalSourcesMu.Unlock()
	dir, err := g.selectedTerminalDirectory(in)
	if err != nil {
		return nil, err
	}
	selected := sandbox.PtySpawnInput{
		Source:    sandbox.PtySource{OwnerID: in.GetOwnerSessionId(), Key: in.GetSourceKey()},
		ProjectID: in.GetProjectId(), Cwd: dir, Profile: sandbox.PtyProfileSandboxed,
		Cols: sandbox.ClampPTYDimension(in.GetCols(), 80), Rows: sandbox.ClampPTYDimension(in.GetRows(), 24),
	}
	var info sandbox.PtySessionInfo
	if in.GetReplaceSessionId() != "" {
		info, err = g.pty.ReplacePrompt(ctx, in.GetReplaceSessionId(), selected)
	} else {
		info, err = g.pty.Spawn(ctx, selected)
	}
	if err != nil {
		return nil, err
	}
	return &clefpb.PtySpawnResponse{Session: projection.PTYSession(info)}, nil
}

func selectsTerminalSource(in *clefpb.PtySpawnRequest) bool {
	return in.GetOwnerSessionId() != "" || in.GetSourceKey() != "" || in.GetReplaceSessionId() != ""
}

func visibleTerminalFolder(folder string) bool {
	for part := range strings.SplitSeq(folder, "/") {
		if strings.HasPrefix(part, ".") || part == "node_modules" {
			return false
		}
	}
	return true
}
