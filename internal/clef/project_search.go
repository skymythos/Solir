package clef

import (
	"context"
	"errors"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func (g *Gateway) searchProjectFiles(ctx context.Context, conn *peerConn, in *clefpb.ListFilesRequest) (*clefpb.ListFilesResponse, error) {
	if err := requireLocalIPCPeer(conn, "content search requires local native host"); err != nil {
		return nil, err
	}
	if in.GetDirectChildren() || in.GetFilter() != "" || in.GetProjectId() == "" {
		return nil, errors.New("invalid content search scope")
	}
	pid, sid := in.GetProjectId(), in.GetSessionId()
	if g.sshHostForWorkspace(pid, sid) != "" {
		return &clefpb.ListFilesResponse{}, nil
	}
	q := in.GetContentQuery()
	result, err := g.projects.SearchProjectFiles(ctx, pid, sid, projects.ContentQuery{Directory: in.GetRelPath(), Query: q.GetQuery(), FileMask: q.GetFileMask()}, g.scrubber.ScrubString)
	if err != nil {
		return nil, err
	}
	res := &clefpb.FileContentResults{Limited: result.Limited, Skipped: result.Skipped, InvalidMask: result.InvalidMask}
	for _, hit := range result.Matches {
		res.Matches = append(res.Matches, &clefpb.FileContentMatch{Path: hit.Path, Line: clampInt32(hit.Line), Before: hit.Before, Match: hit.Match, After: hit.After})
	}
	return &clefpb.ListFilesResponse{Scoped: true, ContentResults: res}, nil
}
