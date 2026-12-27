package clef

import (
	"context"
	"errors"

	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func (g *Gateway) linkedRoot(conn *peerConn, pid, sid, key string) (*pb.TerminalSource, error) {
	if key == "" || !localToolUser(conn) {
		return nil, protectedReview()
	}
	g.terminalSourcesMu.Lock()
	defer g.terminalSourcesMu.Unlock()
	owner, err := g.localToolCopy(pid, sid)
	if err != nil {
		return nil, err
	}
	return g.checkedSource(owner, key)
}

func (g *Gateway) checkedSource(owner *pb.Session, key string) (*pb.TerminalSource, error) {
	var current terminalDirectories
	if err := readToolOptions(g.terminalOptions(owner), &current); err != nil {
		return nil, err
	}
	for _, link := range current.Linked {
		if key == "" || key != link.Key {
			continue
		}
		dir, err := g.terminalDirectory(owner, link.ID, link.Folder)
		if err != nil || dir.GetKey() != key {
			return nil, protectedReview()
		}
		return dir, nil
	}
	return nil, protectedReview()
}

func (g *Gateway) fileReader(conn *peerConn, pid, sid, key string) (*projects.Manager, error) {
	if key == "" {
		return g.projects, nil
	}
	root, err := g.linkedRoot(conn, pid, sid, key)
	if err != nil {
		return nil, err
	}
	return projects.NewManager(g.cfg.SolirHome, func(project, session string) (string, error) {
		if project != pid || session != sid {
			return "", protectedReview()
		}
		return root.Cwd, nil
	}), nil
}

type repositoryLocation struct{ dir, project, session string }

func (g *Gateway) reviewLocation(ctx context.Context, conn *peerConn, pid, sid, key string) (repositoryLocation, error) {
	if !localToolUser(conn) || g.sshHostForWorkspace(pid, sid) != "" {
		return repositoryLocation{}, protectedReview()
	}
	if key == "" {
		dir, err := g.resolveSessionDir(pid, sid)
		return repositoryLocation{dir: dir, project: pid, session: sid}, err
	}
	source, err := g.linkedRoot(conn, pid, sid, key)
	if err != nil {
		return repositoryLocation{}, err
	}
	root, err := projects.SourceRoot(ctx, source.Cwd)
	if err != nil || root != source.Cwd {
		return repositoryLocation{}, protectedReview()
	}
	session := g.sessionSnapshot(source.SessionId)
	return repositoryLocation{dir: root, project: session.GetProjectId(), session: source.SessionId}, nil
}

func (g *Gateway) repositoryReview(ctx context.Context, conn *peerConn, in *pb.ProjectDiffRequest) (*pb.ProjectDiffResponse, error) {
	if err := checkDiffSource(in); err != nil {
		return nil, err
	}
	loc, err := g.reviewLocation(ctx, conn, in.ProjectId, in.SessionId, in.RootKey)
	if err != nil {
		return nil, err
	}
	if in.Source == "commit" {
		return g.commitSnapshot(ctx, loc.dir, in)
	}
	if isTurnReview(in) || in.CommitSha != "" || in.RootKey == "" {
		return nil, protectedReview()
	}
	switch in.Source {
	case "working", "staged", "unstaged", "branch", "session":
	default:
		return nil, protectedReview()
	}
	base := g.reviewBaseCommit(loc.session)
	out := &pb.ProjectDiffResponse{ProjectId: in.ProjectId, Source: in.Source, RootKey: in.RootKey}
	if in.PreviewPath != "" {
		opts := projects.ReviewOptions{Source: in.Source, BaseBranch: in.BaseBranch}
		preview, err := projects.ReviewFileMedia(ctx, loc.dir, base, in.PreviewPath, opts)
		if err != nil {
			return nil, err
		}
		out.Preview = &pb.ReviewMedia{Path: in.PreviewPath, Before: preview.Before, After: preview.After, MediaType: preview.MediaType}
		return out, nil
	}
	files, err := readChanges(ctx, loc.dir, base, in)
	if err != nil {
		return nil, err
	}
	out.Files = g.reviewFiles(files)
	return out, nil
}

func (g *Gateway) commitSnapshot(ctx context.Context, dir string, in *pb.ProjectDiffRequest) (*pb.ProjectDiffResponse, error) {
	if in.TurnId != "" || in.BaseBranch != "" || in.CommitSha == "" {
		return nil, errors.New("commit selection is required")
	}
	parent, err := projects.CommitParent(ctx, dir, in.CommitSha)
	if err != nil {
		return nil, missingTurnReview()
	}
	cp := persistedCheckpoint{WorkDir: dir, TreeSHA: parent, AfterTree: in.CommitSha}
	out, err := g.readSnapshot(ctx, cp, in)
	if err != nil {
		return nil, err
	}
	out.CommitSha = in.CommitSha
	out.RootKey = in.RootKey
	return out, nil
}

func (g *Gateway) sourceLink(ctx context.Context, loc repositoryLocation, path string) (string, error) {
	project := g.projectSnapshot(loc.project)
	if project == nil || project.Archived {
		return "", protectedReview()
	}
	root := project.Dir
	if g.sessionSnapshot(loc.session).GetWorktreePath() != loc.dir {
		root = loc.dir
	}
	return projects.GitHubFile(ctx, root, loc.dir, path)
}

func (g *Gateway) repositoryLog(ctx context.Context, conn *peerConn, in *pb.GitLogAndSyncRequest) (*pb.GitLogAndSyncResponse, error) {
	loc, err := g.reviewLocation(ctx, conn, in.ProjectId, in.SessionId, in.RootKey)
	if err != nil {
		return nil, err
	}
	switch in.Action {
	case gitSource:
		source, err := g.sourceLink(ctx, loc, in.SourcePath)
		if err != nil {
			return nil, err
		}
		return &pb.GitLogAndSyncResponse{RootKey: in.RootKey, SourceUrl: source}, nil
	case gitLog:
		return readGitLog(ctx, loc.dir, in)
	}
	return nil, protectedReview()
}
