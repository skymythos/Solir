package projects

import (
	"bytes"
	"io"
	"mime"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

const metadataSampleBytes = 2048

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
	ext := strings.ToLower(filepath.Ext(relPath))
	if mt, isTxt, known := classifyPathMeta(ext, relPath); known {
		return mt, isTxt
	}
	if size == 0 {
		return "text/plain; charset=utf-8", true
	}
	f, err := os.Open(absPath)
	if err != nil {
		return "application/octet-stream", false
	}
	defer func() { _ = f.Close() }()
	buf := make([]byte, metadataSampleBytes)
	n, _ := io.ReadFull(f, buf)
	return detectFileMetaFromSample(ext, buf[:n])
}

func detectFileMeta(relPath string, sample []byte) (string, bool) {
	ext := strings.ToLower(filepath.Ext(relPath))
	if mt, isTxt, known := classifyPathMeta(ext, relPath); known {
		return mt, isTxt
	}
	return detectFileMetaFromSample(ext, sample)
}

func classifyPathMeta(ext, relPath string) (string, bool, bool) {
	if ext != "" {
		if mt, isTxt, known := classifyKnownExtension(ext); known {
			return mt, isTxt, true
		}
	}
	switch strings.ToLower(filepath.Base(relPath)) {
	case "makefile", "dockerfile", "agents.md", ".gitignore", ".env", ".dockerignore":
		return "text/plain; charset=utf-8", true, true
	}
	return "", false, false
}

func detectFileMetaFromSample(ext string, sample []byte) (string, bool) {
	if len(sample) == 0 {
		return "text/plain; charset=utf-8", true
	}
	if !bytes.ContainsRune(sample, 0) && utf8.Valid(sample) {
		if mt := mime.TypeByExtension(ext); mt != "" {
			return mt, true
		}
		return "text/plain; charset=utf-8", true
	}
	if mt := mime.TypeByExtension(ext); mt != "" {
		return mt, false
	}
	return "application/octet-stream", false
}

type knownExtMeta struct {
	mediaType string
	isText    bool
}

var knownExtensionMap = map[string]knownExtMeta{
	".md":       {mediaType: "text/markdown; charset=utf-8", isText: true},
	".markdown": {mediaType: "text/markdown; charset=utf-8", isText: true},
	".html":     {mediaType: "text/html; charset=utf-8", isText: true},
	".htm":      {mediaType: "text/html; charset=utf-8", isText: true},
	".css":      {mediaType: "text/css; charset=utf-8", isText: true},
	".scss":     {mediaType: "text/css; charset=utf-8", isText: true},
	".js":       {mediaType: "application/javascript; charset=utf-8", isText: true},
	".mjs":      {mediaType: "application/javascript; charset=utf-8", isText: true},
	".cjs":      {mediaType: "application/javascript; charset=utf-8", isText: true},
	".ts":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".tsx":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".jsx":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".json":     {mediaType: "application/json; charset=utf-8", isText: true},
	".yaml":     {mediaType: "text/yaml; charset=utf-8", isText: true},
	".yml":      {mediaType: "text/yaml; charset=utf-8", isText: true},
	".toml":     {mediaType: "text/plain; charset=utf-8", isText: true},
	".go":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".swift":    {mediaType: "text/plain; charset=utf-8", isText: true},
	".py":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".rs":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".sh":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".zsh":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".sql":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".txt":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".log":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".c":        {mediaType: "text/plain; charset=utf-8", isText: true},
	".h":        {mediaType: "text/plain; charset=utf-8", isText: true},
	".cpp":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".hpp":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".java":     {mediaType: "text/plain; charset=utf-8", isText: true},
	".kt":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".rb":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".php":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".env":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".ini":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".conf":     {mediaType: "text/plain; charset=utf-8", isText: true},
	".csv":      {mediaType: "text/csv; charset=utf-8", isText: true},
	".tsv":      {mediaType: "text/csv; charset=utf-8", isText: true},
	".xml":      {mediaType: "application/xml; charset=utf-8", isText: true},
	".svg":      {mediaType: "image/svg+xml", isText: true},
	".png":      {mediaType: "image/png", isText: false},
	".jpg":      {mediaType: "image/jpeg", isText: false},
	".jpeg":     {mediaType: "image/jpeg", isText: false},
	".gif":      {mediaType: "image/gif", isText: false},
	".webp":     {mediaType: "image/webp", isText: false},
	".ico":      {mediaType: "image/x-icon", isText: false},
	".pdf":      {mediaType: "application/pdf", isText: false},
	".docx":     {mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", isText: false},
	".xlsx":     {mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", isText: false},
	".pptx":     {mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", isText: false},
	".doc":      {mediaType: "application/msword", isText: false},
	".xls":      {mediaType: "application/vnd.ms-excel", isText: false},
	".ppt":      {mediaType: "application/vnd.ms-powerpoint", isText: false},
	".zip":      {mediaType: "application/zip", isText: false},
	".mp4":      {mediaType: "video/mp4", isText: false},
	".mp3":      {mediaType: "audio/mpeg", isText: false},
	".wav":      {mediaType: "audio/wav", isText: false},
}

func classifyKnownExtension(ext string) (mediaType string, isText bool, known bool) {
	meta, ok := knownExtensionMap[ext]
	if !ok {
		return "", false, false
	}
	return meta.mediaType, meta.isText, true
}
