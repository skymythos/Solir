package clef

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const maxAttachmentNameBytes = 255

func (g *Gateway) attachmentLabels(names []string, count int) []string {
	if len(names) == 0 || len(names) != count {
		return nil
	}
	for i, name := range names {
		names[i] = g.scrubber.ScrubString(attachmentLabel(name))
	}
	return names
}

func attachmentLabel(raw string) string {
	name := filepath.Base(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"))
	if name == "." || name == ".." || name == "/" || len(name) > maxAttachmentNameBytes {
		return ""
	}
	for _, ch := range name {
		if unicode.IsControl(ch) || unicode.Is(unicode.Cf, ch) {
			return ""
		}
	}
	return name
}

type stagedAttachments struct {
	paths            []string
	images           []adapters.PromptImage
	localImage       bool
	unsupportedImage bool
}

type promptAttachment struct {
	name string
	data []byte
}

func (g *Gateway) attachmentSource(sessionID, ref string, remaining int) (promptAttachment, error) {
	if !strings.HasPrefix(ref, "solir://attachments/") {
		if g.cfg.Policy == nil || !g.cfg.Policy.IsPathWithinAllowedScope(ref) {
			return promptAttachment{}, fmt.Errorf("attachment path %q is outside allowed sandbox scope", ref)
		}
		return promptAttachment{name: filepath.Clean(ref)}, nil
	}
	if g.cfg.Sessions == nil {
		return promptAttachment{}, errors.New("session log unavailable")
	}
	data, err := g.cfg.Sessions.ReadAttachmentURI(sessionID, ref)
	if err != nil {
		return promptAttachment{}, err
	}
	if len(data) > remaining {
		return promptAttachment{}, errors.New("attachments exceed the turn size limit")
	}
	return promptAttachment{name: filepath.Base(ref), data: data}, nil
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
		src, err := g.attachmentSource(sessionID, ref, remaining)
		if err != nil {
			return staged, err
		}
		if src.data == nil {
			staged.addLocalPath(src.name)
			continue
		}
		dest := filepath.Join(dir, src.name)
		data := src.data
		if err := stageUpload(data, dest); err != nil {
			return staged, err
		}
		remaining -= len(data)
		staged.paths = append(staged.paths, dest)
		staged.addImage(data)
	}
	return staged, nil
}

func stageUpload(data []byte, dest string) error {
	out, err := os.CreateTemp(filepath.Dir(dest), ".upload-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(out.Name()) }()
	_, writeErr := out.Write(data)
	closeErr := out.Close()
	if err := errors.Join(writeErr, closeErr); err != nil {
		return err
	}
	return os.Rename(out.Name(), dest)
}

func (staged *stagedAttachments) addLocalPath(path string) {
	staged.paths = append(staged.paths, path)
	switch strings.ToLower(filepath.Ext(path)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		staged.localImage = true
	case ".bmp", ".tiff", ".heic":
		staged.unsupportedImage = true
	}
}

func (staged *stagedAttachments) addImage(data []byte) {
	mime := http.DetectContentType(data)
	switch mime {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
		staged.images = append(staged.images, adapters.PromptImage{MIME: mime, Data: base64.StdEncoding.EncodeToString(data)})
	default:
		staged.unsupportedImage = staged.unsupportedImage || strings.HasPrefix(mime, "image/")
	}
}
