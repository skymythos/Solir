package clef

import (
	"context"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func (g *Gateway) opProjectListFiles(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ListFilesRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.RootKey != "" && (!in.DirectChildren || in.ContentQuery != nil || g.sshHostForProject(in.ProjectId) != "") {
		return nil, protectedReview()
	}
	if in.GetContentQuery() != nil {
		return g.searchProjectFiles(ctx, conn, &in)
	}
	if hostID := g.sshHostForProject(in.GetProjectId()); hostID != "" {
		var resp clefpb.ListFilesResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	scoped := in.GetDirectChildren() || in.GetFilter() != ""
	reader, err := g.fileReader(conn, in.ProjectId, in.SessionId, in.RootKey)
	if err != nil {
		return nil, err
	}
	entries, truncated, err := listProjectTree(ctx, reader, &in, scoped)
	if err != nil {
		return nil, err
	}
	return &clefpb.ListFilesResponse{Files: projectTreeNodes(entries), Truncated: truncated, Scoped: scoped, RootKey: in.RootKey}, nil
}

func projectTreeNodes(entries []projects.SessionFileEntry) []*clefpb.FileNode {
	nodes := make([]*clefpb.FileNode, 0, len(entries))
	for _, entry := range entries {
		nodes = append(nodes, &clefpb.FileNode{
			Path: entry.Path, Name: entry.Name, IsDir: entry.Kind == "directory", Size: entry.Size, Language: filepath.Ext(entry.Name),
		})
	}
	return nodes
}

func listProjectTree(ctx context.Context, reader *projects.Manager, in *clefpb.ListFilesRequest, scoped bool) ([]projects.SessionFileEntry, bool, error) {
	if scoped {
		return reader.BrowseProjectFiles(ctx, in.GetProjectId(), in.GetSessionId(), projects.ProjectTreeQuery{
			Directory: in.GetRelPath(), Filter: in.GetFilter(), DirectChildren: in.GetDirectChildren(),
		})
	}
	entries, truncated, _, err := reader.ListWorkspaceFiles(in.GetProjectId(), "project", in.GetSessionId())
	return entries, truncated, err
}

const (
	maxTextFileReadBytes   int64 = 1 << 20
	maxBinaryFileReadBytes int64 = 8 << 20
)

func (g *Gateway) opProjectReadFile(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ReadFileRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForProject(in.GetProjectId()); hostID != "" {
		if in.GetRootKey() != "" {
			return nil, protectedReview()
		}
		var resp clefpb.ReadFileResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	relPath := strings.TrimSpace(in.GetRelPath())
	if relPath == "" {
		return nil, fmt.Errorf("rel_path is required")
	}
	if in.RootKey != "" && in.IncludeAttribution {
		return nil, protectedReview()
	}
	reader, err := g.fileReader(conn, in.ProjectId, in.SessionId, in.RootKey)
	if err != nil {
		return nil, err
	}
	return g.readProjectDocument(ctx, reader, &in, relPath)
}

func (g *Gateway) readProjectDocument(ctx context.Context, reader *projects.Manager, in *clefpb.ReadFileRequest, relPath string) (*clefpb.ReadFileResponse, error) {
	f, meta, err := reader.OpenWorkspaceFileForRaw(in.GetProjectId(), "project", in.GetSessionId(), relPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	if meta.Path != filepath.ToSlash(filepath.Clean(relPath)) {
		return nil, fmt.Errorf("unsupported file type")
	}
	if meta.Text {
		result, err := g.readPreviewDocument(ctx, in, meta, f)
		if err != nil {
			return nil, err
		}
		result.RootKey = in.RootKey
		return result, nil
	}
	data, truncated, readErr := readBoundedFileBytes(f, meta.Size, maxBinaryFileReadBytes)
	if readErr != nil {
		return nil, readErr
	}
	result := &clefpb.ReadFileResponse{RootKey: in.RootKey,
		RelPath:   meta.Path,
		Revision:  meta.Revision,
		MediaType: meta.MediaType,
		IsBinary:  true,
		RawBytes:  data,
		TotalSize: meta.Size,
		Truncated: truncated,
	}
	if in.GetIncludeDocument() {
		g.officePreview(ctx, result)
	}
	return result, nil
}

func (g *Gateway) readPreviewDocument(ctx context.Context, in *clefpb.ReadFileRequest, meta projects.SessionFileEntry, f io.Reader) (*clefpb.ReadFileResponse, error) {
	data, truncated, readErr := readBoundedFileBytes(f, meta.Size, maxTextFileReadBytes)
	if readErr != nil {
		return nil, readErr
	}
	if in.GetIncludeAttribution() {
		if truncated {
			return nil, fmt.Errorf("attribution unavailable for truncated files")
		}
		return g.readFileAttribution(ctx, in, meta.Revision, data)
	}
	raw := string(data)
	content := g.scrubber.ScrubString(strings.ToValidUTF8(raw, "\uFFFD"))
	return &clefpb.ReadFileResponse{
		RelPath:   meta.Path,
		Content:   content,
		Redacted:  content != raw,
		Revision:  meta.Revision,
		MediaType: meta.MediaType,
		IsBinary:  false,
		TotalSize: meta.Size,
		Truncated: truncated,
	}, nil
}

func (g *Gateway) readFileAttribution(ctx context.Context, in *clefpb.ReadFileRequest, revision string, contents []byte) (*clefpb.ReadFileResponse, error) {
	dir, err := g.resolveSessionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	spans, err := projects.FileAttribution(ctx, dir, in.GetRelPath(), contents)
	if err != nil {
		return nil, err
	}
	resp := &clefpb.ReadFileResponse{RelPath: in.GetRelPath(), Revision: revision}
	for _, span := range spans {
		resp.Attribution = append(resp.Attribution, &clefpb.FileAttribution{
			StartLine: clampInt32(span.StartLine), Count: clampInt32(span.Count), CommitId: span.CommitID,
			Author: g.scrubber.ScrubString(span.Author), Timestamp: span.Timestamp, Summary: g.scrubber.ScrubString(span.Summary),
		})
	}
	return resp, nil
}

func readBoundedFileBytes(r io.Reader, totalSize, limit int64) ([]byte, bool, error) {
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, false, err
	}
	truncated := totalSize > limit
	if int64(len(data)) > limit {
		data = data[:limit]
		truncated = true
	}
	return data, truncated, nil
}

func (g *Gateway) opBlobFetch(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.BlobFetchRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.cfg.Sessions == nil {
		return nil, fmt.Errorf("sessionlog unavailable")
	}
	data, err := g.cfg.Sessions.ReadAttachment(in.GetSessionId(), in.GetSha256())
	if err != nil {
		return nil, err
	}
	data = g.scrubber.ScrubBytes(data)
	chunk, err := bus.EncodeBinaryChunk(req.GetReqId(), data)
	if err != nil {
		return nil, err
	}
	if err := conn.sendFrame(bus.FrameKindBlobChunk, chunk); err != nil {
		return nil, err
	}
	return &clefpb.BlobFetchResponse{
		Sha256:     in.GetSha256(),
		TotalBytes: uint64(len(data)),
		MimeType:   "application/octet-stream",
	}, nil
}
