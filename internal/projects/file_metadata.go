package projects

import (
	"os"
	"path/filepath"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/projects/internal/textsearch"
)

func workspaceFileEntry(scope, cleanRel string, info os.FileInfo, data []byte) SessionFileEntry {
	mediaType, isText := detectFileMeta(cleanRel, data)
	return workspaceEntry(scope, cleanRel, info, mediaType, isText)
}

func workspaceEntry(scope, cleanRel string, info os.FileInfo, mediaType string, isText bool) SessionFileEntry {
	entry := SessionFileEntry{
		Scope:     scope,
		Path:      cleanRel,
		Name:      filepath.Base(cleanRel),
		Kind:      "file",
		MediaType: mediaType,
		Text:      isText,
	}
	if info == nil {
		entry.UpdatedAt = time.Now().UTC()
		return entry
	}
	entry.Revision = formatRevision(info)
	entry.Size = info.Size()
	entry.UpdatedAt = info.ModTime().UTC()
	return entry
}

func detectFileMetaFromPath(relPath, absPath string, size int64) (string, bool) {
	return textsearch.DetectFileMetaFromPath(relPath, absPath, size)
}

func detectFileMeta(relPath string, sample []byte) (string, bool) {
	return textsearch.DetectFileMeta(relPath, sample)
}

func classifyPathMeta(ext, relPath string) (string, bool, bool) {
	return textsearch.ClassifyPathMeta(ext, relPath)
}
