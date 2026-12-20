package clef

import (
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type stagedAttachments struct {
	paths  []string
	images []adapters.PromptImage
}

func (g *Gateway) resolveValidatedAttachments(sessionID string, refs []string, layout *sandbox.SandboxLayout) (stagedAttachments, error) {
	var staged stagedAttachments
	if len(refs) == 0 {
		return staged, nil
	}
	_, _, dir, err := layout.EnsureSessionDirs(sessionID)
	if err != nil {
		return staged, err
	}
	remaining := maxAttachmentUploadBytes
	for _, ref := range refs {
		digest, src, err := g.attachmentSource(sessionID, ref)
		if err != nil {
			return staged, err
		}
		if digest == "" {
			staged.paths = append(staged.paths, src)
			continue
		}
		dest := filepath.Join(dir, digest)
		data, err := stageUpload(src, dest, remaining)
		if err != nil {
			return staged, err
		}
		remaining -= len(data)
		staged.paths = append(staged.paths, dest)
		switch mime := http.DetectContentType(data); mime {
		case "image/png", "image/jpeg", "image/webp", "image/gif":
			staged.images = append(staged.images, adapters.PromptImage{MIME: mime, Data: base64.StdEncoding.EncodeToString(data)})
		}
	}
	return staged, nil
}

func stageUpload(src, dest string, remaining int) ([]byte, error) {
	in, err := os.Open(src)
	if err != nil {
		return nil, err
	}
	data, readErr := io.ReadAll(io.LimitReader(in, int64(remaining)+1))
	if err := errors.Join(readErr, in.Close()); err != nil {
		return nil, err
	}
	if len(data) > remaining {
		return nil, errors.New("attachments exceed the turn size limit")
	}
	out, err := os.CreateTemp(filepath.Dir(dest), ".upload-*")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.Remove(out.Name()) }()
	_, writeErr := out.Write(data)
	closeErr := out.Close()
	if err := errors.Join(writeErr, closeErr); err != nil {
		return nil, err
	}
	return data, os.Rename(out.Name(), dest)
}
