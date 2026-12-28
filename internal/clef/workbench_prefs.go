package clef

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/navigation"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func localToolUser(conn *peerConn) bool {
	return conn != nil && localReviewPeer(conn.peer)
}

func (g *Gateway) localToolCopy(pid, sid string) (*clefpb.Session, error) {
	sess := g.localReviewSession(pid, sid)
	if sess == nil || sess.GetSshHostId() != "" || g.projectSnapshot(pid).GetSshHostId() != "" {
		return nil, protectedReview()
	}
	dir, err := g.resolveWritableSessionDir(pid, sid)
	if err != nil || dir != sess.GetWorktreePath() {
		return nil, protectedReview()
	}
	return sess, nil
}

func (g *Gateway) workbenchPath(name string) string {
	return filepath.Join(g.cfg.SolirHome, "workbench", name+".json")
}

func workbenchKey(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(digest[:])
}

func readToolOptions(path string, options any) error {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(data, options)
}

var errToolDocument = errors.New("a complete, current file without redactions is required")

func (g *Gateway) toolDocument(ctx context.Context, sess *clefpb.Session, path, revision string) (*clefpb.ReadFileResponse, error) {
	return g.readToolFile(ctx, sess, path, revision, false)
}

func (g *Gateway) readToolFile(ctx context.Context, sess *clefpb.Session, path, revision string, binary bool) (*clefpb.ReadFileResponse, error) {
	if !navigation.SafePath(sess.GetWorktreePath(), path) || sandbox.ValidateGrantPath(filepath.Join(sess.GetWorktreePath(), path), g.cfg.UserHome) != nil {
		return nil, errToolDocument
	}
	file, meta, err := g.projects.OpenWorkspaceFileForRaw(sess.GetProjectId(), "project", sess.GetId(), path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	if meta.Path != path || revision != "" && meta.Revision != revision || ctx.Err() != nil {
		return nil, errToolDocument
	}
	target := filepath.Join(sess.GetWorktreePath(), filepath.FromSlash(path))
	if !matchesToolFile(file, target, meta) {
		return nil, errToolDocument
	}
	if !meta.Text && binary {
		return g.viewerBinary(file, meta.Size, meta.Revision)
	}
	return g.toolText(ctx, file, meta)
}

func (g *Gateway) toolText(ctx context.Context, file *os.File, meta projects.SessionFileEntry) (*clefpb.ReadFileResponse, error) {
	if !meta.Text || meta.Size > maxTextFileReadBytes {
		return nil, errToolDocument
	}
	doc, err := g.readPreviewDocument(ctx, &clefpb.ReadFileRequest{}, meta, file)
	if err != nil {
		return nil, err
	}
	if doc.GetRedacted() || doc.GetTruncated() {
		return nil, errToolDocument
	}
	return doc, nil
}

func matchesToolFile(file *os.File, path string, meta projects.SessionFileEntry) bool {
	real, err := filepath.EvalSymlinks(path)
	if err != nil || real != path {
		return false
	}
	opened, err := file.Stat()
	if err != nil {
		return false
	}
	resolved, err := os.Lstat(path)
	return err == nil && resolved != nil && resolved.Mode().IsRegular() && os.SameFile(opened, resolved) && opened.Size() == meta.Size && opened.ModTime().Equal(meta.UpdatedAt)
}

func (g *Gateway) viewerBinary(file *os.File, size int64, revision string) (*clefpb.ReadFileResponse, error) {
	if size <= 0 || size > maxBinaryFileReadBytes {
		return nil, errToolDocument
	}
	data, truncated, err := readBoundedFileBytes(file, size, maxBinaryFileReadBytes)
	if err != nil || truncated || int64(len(data)) != size || !bytes.Equal(data, g.scrubber.ScrubBytes(data)) {
		return nil, errToolDocument
	}
	return &clefpb.ReadFileResponse{IsBinary: true, Revision: revision, RawBytes: data}, nil
}
