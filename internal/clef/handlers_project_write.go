package clef

import (
	"context"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func (g *Gateway) mutateProjectPath(req *clefpb.RpcRequest, in workspaceRequest, mutate func(string, string) (string, error)) (proto.Message, error) {
	if err := proto.Unmarshal(req.GetPayload(), in); err != nil {
		return nil, err
	}
	pid, sid := in.GetProjectId(), in.GetSessionId()
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	if _, err := g.resolveWritableSessionDir(pid, sid); err != nil {
		return nil, err
	}
	path, err := mutate(pid, sid)
	if err != nil {
		return nil, err
	}
	return &clefpb.ProjectPathMutationResponse{Ok: true, RelPath: path}, nil
}

func (g *Gateway) opProjectCreateDir(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "creating workspace directories requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.ProjectCreateDirRequest
	return g.mutateProjectPath(req, &in, func(pid, sid string) (string, error) {
		entry, err := g.projects.CreateWorkspaceDir(pid, "project", sid, in.GetRelPath())
		return entry.Path, err
	})
}

func (g *Gateway) opProjectRenamePath(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "renaming workspace paths requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.ProjectRenamePathRequest
	return g.mutateProjectPath(req, &in, func(pid, sid string) (string, error) {
		entry, err := g.projects.RenameWorkspacePath(pid, "project", sid, in.GetOldPath(), in.GetNewPath())
		return entry.Path, err
	})
}

func (g *Gateway) opProjectDeletePath(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "deleting workspace paths requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.ProjectDeletePathRequest
	return g.mutateProjectPath(req, &in, func(pid, sid string) (string, error) {
		rel := strings.TrimSpace(in.GetRelPath())
		return rel, g.projects.DeleteWorkspacePath(pid, "project", sid, rel)
	})
}

func (g *Gateway) opProjectWriteFile(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "editing files requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.WriteFileRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForProject(in.GetProjectId()); hostID != "" {
		if len(in.GetDocumentEdits()) > 0 {
			return nil, protectedReview()
		}
		var resp clefpb.WriteFileResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	if _, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId()); err != nil {
		return nil, err
	}
	data := []byte(in.GetContent())
	if len(in.GetDocumentEdits()) > 0 {
		if !localToolUser(conn) {
			return nil, protectedReview()
		}
		updated, err := g.editDocument(ctx, &in)
		if err != nil {
			return nil, err
		}
		data = updated
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	meta, err := g.projects.WriteWorkspaceFile(in.GetProjectId(), "project", in.GetSessionId(), in.GetRelPath(), data, in.GetExpectedRevision())
	if err != nil {
		return nil, err
	}
	g.refreshSparseThreadVerifiedChange(ctx, in.GetSessionId())
	return &clefpb.WriteFileResponse{Revision: meta.Revision}, nil
}
