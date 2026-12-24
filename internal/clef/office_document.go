package clef

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/office"
	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func isOfficePath(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".docx", ".xlsx":
		return true
	default:
		return false
	}
}

func (g *Gateway) officePreview(ctx context.Context, res *pb.ReadFileResponse) {
	if res.Truncated || !isOfficePath(res.RelPath) {
		return
	}
	book, err := office.Open(ctx, res.RelPath, res.RawBytes, g.scrubber.ScrubString)
	res.RawBytes = nil
	if err != nil {
		return
	}
	res.Document = book.Document
	res.Redacted = book.Redacted
}

func (g *Gateway) editDocument(ctx context.Context, in *pb.WriteFileRequest) ([]byte, error) {
	if in.GetExpectedRevision() == "" || in.GetContent() != "" || !isOfficePath(in.GetRelPath()) {
		return nil, office.ErrInvalidEdit
	}
	file, meta, err := g.projects.OpenWorkspaceFileForRaw(in.GetProjectId(), "project", in.GetSessionId(), in.GetRelPath())
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	if meta.Revision != in.GetExpectedRevision() {
		return nil, projects.ErrRevisionConflict
	}
	if meta.Path != in.GetRelPath() || meta.Text || meta.Size > maxBinaryFileReadBytes {
		return nil, office.ErrUnsupported
	}
	data, truncated, err := readBoundedFileBytes(file, meta.Size, maxBinaryFileReadBytes)
	if err != nil {
		return nil, err
	}
	if truncated {
		return nil, office.ErrUnsupported
	}
	book, err := office.Open(ctx, meta.Path, data, g.scrubber.ScrubString)
	if err != nil {
		return nil, fmt.Errorf("read document: %w", err)
	}
	return book.Edit(ctx, in.GetDocumentEdits())
}
