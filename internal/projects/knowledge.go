package projects

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	maxPromptMemoryChars   = 4000
	maxPromptArtifactItems = 20
	artifactsIndexFilename = "artifacts_index.json"
)

type ProjectMemorySnapshot struct {
	Content   string `json:"content"`
	Revision  string `json:"revision"`
	UpdatedAt string `json:"updatedAt"`
}

type ArtifactRecord struct {
	Path             string `json:"path"`
	Title            string `json:"title"`
	MediaType        string `json:"mediaType"`
	Size             int64  `json:"size"`
	Revision         string `json:"revision"`
	ProducerThreadID string `json:"producerThreadId,omitempty"`
	ProducerTitle    string `json:"producerTitle,omitempty"`
	UpdatedAt        string `json:"updatedAt"`
	Text             bool   `json:"text"`
}

type artifactIndexMeta struct {
	Title            string `json:"title,omitempty"`
	ProducerThreadID string `json:"producerThreadId,omitempty"`
	ProducerTitle    string `json:"producerTitle,omitempty"`
	UpdatedAt        string `json:"updatedAt,omitempty"`
}

type artifactsIndexDoc struct {
	Items map[string]artifactIndexMeta `json:"items"`
}

func (m *Manager) artifactsIndexPath(projectID string) string {
	return filepath.Join(filepath.Dir(m.memoryPath(projectID)), artifactsIndexFilename)
}

func writePrivateFileAtomic(target string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.tmp.%d", target, time.Now().UnixNano())
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, target); err != nil {
		if rmErr := os.Remove(tmp); rmErr != nil && !os.IsNotExist(rmErr) {
			return fmt.Errorf("%w (cleanup temp: %w)", err, rmErr)
		}
		return err
	}
	return nil
}

func readProjectMemorySnapshot(memPath string) (ProjectMemorySnapshot, error) {
	info, err := os.Lstat(memPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ProjectMemorySnapshot{}, nil
		}
		return ProjectMemorySnapshot{}, err
	}
	if info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return ProjectMemorySnapshot{}, errors.New("invalid memory file type")
	}
	raw, err := os.ReadFile(memPath)
	if err != nil {
		return ProjectMemorySnapshot{}, err
	}
	return ProjectMemorySnapshot{
		Content:   string(raw),
		Revision:  formatRevision(info),
		UpdatedAt: info.ModTime().UTC().Format(time.RFC3339),
	}, nil
}

func (m *Manager) ReadProjectMemory(projectID string) (ProjectMemorySnapshot, error) {
	id := strings.TrimSpace(projectID)
	if id == "" {
		return ProjectMemorySnapshot{}, errors.New("project_id is required")
	}
	rt := m.getOrCreateProject(id, "", "")
	rt.knowledgeMu.Lock()
	defer rt.knowledgeMu.Unlock()
	return readProjectMemorySnapshot(m.memoryPath(id))
}

func writeProjectMemoryLocked(memPath, content, expectedRevision string) (ProjectMemorySnapshot, error) {
	current, err := readProjectMemorySnapshot(memPath)
	if err != nil {
		return ProjectMemorySnapshot{}, err
	}
	if expectedRevision != "" && current.Revision != expectedRevision {
		return ProjectMemorySnapshot{}, ErrRevisionConflict
	}
	if err := writePrivateFileAtomic(memPath, []byte(content)); err != nil {
		return ProjectMemorySnapshot{}, err
	}
	return readProjectMemorySnapshot(memPath)
}

func (m *Manager) WriteProjectMemory(projectID, content, expectedRevision string) (ProjectMemorySnapshot, error) {
	id := strings.TrimSpace(projectID)
	if id == "" {
		return ProjectMemorySnapshot{}, errors.New("project_id is required")
	}
	rt := m.getOrCreateProject(id, "", "")
	rt.knowledgeMu.Lock()
	defer rt.knowledgeMu.Unlock()
	return writeProjectMemoryLocked(m.memoryPath(id), content, strings.TrimSpace(expectedRevision))
}

func formatAttributedMemoryAppend(existing, entry, producerLabel string) string {
	label := strings.TrimSpace(producerLabel)
	if label == "" {
		label = "Coordinator"
	}
	stamp := time.Now().UTC().Format("2006-01-02 15:04 UTC")
	section := fmt.Sprintf("## [%s] %s\n%s\n", stamp, label, strings.TrimSpace(entry))
	trimmed := strings.TrimRight(existing, "\r\n")
	if trimmed == "" {
		return section
	}
	return trimmed + "\n\n" + section
}

func (m *Manager) AppendProjectMemory(projectID, entry, producerLabel string) (ProjectMemorySnapshot, error) {
	id := strings.TrimSpace(projectID)
	if id == "" {
		return ProjectMemorySnapshot{}, errors.New("project_id is required")
	}
	trimmedEntry := strings.TrimSpace(entry)
	if trimmedEntry == "" {
		return ProjectMemorySnapshot{}, errors.New("memory content is required")
	}
	rt := m.getOrCreateProject(id, "", "")
	rt.knowledgeMu.Lock()
	defer rt.knowledgeMu.Unlock()
	memPath := m.memoryPath(id)
	current, err := readProjectMemorySnapshot(memPath)
	if err != nil {
		return ProjectMemorySnapshot{}, err
	}
	nextContent := formatAttributedMemoryAppend(current.Content, trimmedEntry, producerLabel)
	return writeProjectMemoryLocked(memPath, nextContent, current.Revision)
}

func readArtifactsIndex(indexPath string) artifactsIndexDoc {
	raw, err := os.ReadFile(indexPath)
	if err != nil {
		return artifactsIndexDoc{Items: make(map[string]artifactIndexMeta)}
	}
	var doc artifactsIndexDoc
	if uErr := json.Unmarshal(raw, &doc); uErr != nil || doc.Items == nil {
		return artifactsIndexDoc{Items: make(map[string]artifactIndexMeta)}
	}
	return doc
}

func writeArtifactsIndex(indexPath string, doc artifactsIndexDoc) error {
	if doc.Items == nil {
		doc.Items = make(map[string]artifactIndexMeta)
	}
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	return writePrivateFileAtomic(indexPath, raw)
}

func mergeArtifactRecord(entry SessionFileEntry, meta artifactIndexMeta, hasMeta bool) ArtifactRecord {
	title := filepath.Base(entry.Path)
	updatedAt := entry.UpdatedAt.UTC().Format(time.RFC3339)
	var producerThreadID, producerTitle string
	if hasMeta {
		if strings.TrimSpace(meta.Title) != "" {
			title = strings.TrimSpace(meta.Title)
		}
		producerThreadID = meta.ProducerThreadID
		producerTitle = meta.ProducerTitle
		if entry.UpdatedAt.IsZero() && meta.UpdatedAt != "" {
			updatedAt = meta.UpdatedAt
		}
	}
	return ArtifactRecord{
		Path:             entry.Path,
		Title:            title,
		MediaType:        entry.MediaType,
		Size:             entry.Size,
		Revision:         entry.Revision,
		ProducerThreadID: producerThreadID,
		ProducerTitle:    producerTitle,
		UpdatedAt:        updatedAt,
		Text:             entry.Text,
	}
}

func (m *Manager) listProjectArtifactsLocked(id string) ([]ArtifactRecord, error) {
	entries, _, _, err := m.ListWorkspaceFiles(id, string(scopeArtifacts), "")
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []ArtifactRecord{}, nil
		}
		return nil, err
	}
	doc := readArtifactsIndex(m.artifactsIndexPath(id))
	out := make([]ArtifactRecord, 0, len(entries))
	for _, entry := range entries {
		if entry.Kind == "directory" {
			continue
		}
		meta, ok := doc.Items[entry.Path]
		out = append(out, mergeArtifactRecord(entry, meta, ok))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].UpdatedAt != out[j].UpdatedAt {
			return out[i].UpdatedAt > out[j].UpdatedAt
		}
		return out[i].Path < out[j].Path
	})
	return out, nil
}

func (m *Manager) ListProjectArtifacts(projectID string) ([]ArtifactRecord, error) {
	id := strings.TrimSpace(projectID)
	if id == "" {
		return nil, errors.New("project_id is required")
	}
	rt := m.getOrCreateProject(id, "", "")
	rt.knowledgeMu.Lock()
	defer rt.knowledgeMu.Unlock()
	return m.listProjectArtifactsLocked(id)
}

func (m *Manager) WriteProjectArtifact(projectID, relPath, title, producerThreadID, producerTitle string, data []byte) (ArtifactRecord, error) {
	id := strings.TrimSpace(projectID)
	if id == "" {
		return ArtifactRecord{}, errors.New("project_id is required")
	}
	rt := m.getOrCreateProject(id, "", "")
	rt.knowledgeMu.Lock()
	defer rt.knowledgeMu.Unlock()

	entry, err := m.WriteWorkspaceFile(id, string(scopeArtifacts), "", relPath, data, "")
	if err != nil {
		return ArtifactRecord{}, err
	}
	resolvedTitle := strings.TrimSpace(title)
	if resolvedTitle == "" {
		resolvedTitle = filepath.Base(entry.Path)
	}
	meta := artifactIndexMeta{
		Title:            resolvedTitle,
		ProducerThreadID: strings.TrimSpace(producerThreadID),
		ProducerTitle:    strings.TrimSpace(producerTitle),
		UpdatedAt:        entry.UpdatedAt.UTC().Format(time.RFC3339),
	}
	idxPath := m.artifactsIndexPath(id)
	doc := readArtifactsIndex(idxPath)
	doc.Items[entry.Path] = meta
	if err := writeArtifactsIndex(idxPath, doc); err != nil {
		return ArtifactRecord{}, err
	}
	return mergeArtifactRecord(entry, meta, true), nil
}

func (m *Manager) ReadProjectArtifact(projectID, relPath string, maxBytes int64) ([]byte, ArtifactRecord, bool, error) {
	id := strings.TrimSpace(projectID)
	if id == "" {
		return nil, ArtifactRecord{}, false, errors.New("project_id is required")
	}
	rt := m.getOrCreateProject(id, "", "")
	rt.knowledgeMu.Lock()
	defer rt.knowledgeMu.Unlock()

	data, entry, err := m.ReadWorkspaceFile(id, string(scopeArtifacts), "", relPath, maxBytes)
	if err != nil {
		return nil, ArtifactRecord{}, false, err
	}
	doc := readArtifactsIndex(m.artifactsIndexPath(id))
	meta, ok := doc.Items[entry.Path]
	rec := mergeArtifactRecord(entry, meta, ok)
	truncated := entry.Size > int64(len(data))
	return data, rec, truncated, nil
}

func (m *Manager) DeleteProjectArtifact(projectID, relPath string) error {
	id := strings.TrimSpace(projectID)
	if id == "" {
		return errors.New("project_id is required")
	}
	trimmedPath := strings.TrimSpace(relPath)
	if trimmedPath == "" {
		return errors.New("artifact path is required")
	}
	rt := m.getOrCreateProject(id, "", "")
	rt.knowledgeMu.Lock()
	defer rt.knowledgeMu.Unlock()

	if err := m.DeleteSessionFile(id, string(scopeArtifacts), trimmedPath); err != nil {
		return err
	}
	idxPath := m.artifactsIndexPath(id)
	doc := readArtifactsIndex(idxPath)
	cleaned := filepath.ToSlash(filepath.Clean(trimmedPath))
	delete(doc.Items, trimmedPath)
	delete(doc.Items, cleaned)
	return writeArtifactsIndex(idxPath, doc)
}

const maxTailNewlineLookaheadRunes = 256

func formatBoundedMemoryPrompt(content string) string {
	trimmed := strings.TrimSpace(content)
	if trimmed == "" {
		return ""
	}
	runes := []rune(trimmed)
	if len(runes) <= maxPromptMemoryChars {
		return "[Project Memory]\n" + trimmed
	}
	tail := runes[len(runes)-maxPromptMemoryChars:]
	lookahead := min(len(tail), maxTailNewlineLookaheadRunes)
	for i := range lookahead {
		if tail[i] == '\n' && i+1 < len(tail) {
			tail = tail[i+1:]
			break
		}
	}
	return "[Project Memory]\n...(older entries omitted; call project_memory_read for full memory)\n" + strings.TrimLeft(string(tail), "\r\n")
}

func formatArtifactPromptItem(art ArtifactRecord) string {
	producer := art.ProducerTitle
	if producer == "" {
		producer = art.ProducerThreadID
	}
	if producer == "" {
		producer = "project"
	}
	return fmt.Sprintf("- %s (%s, %d bytes, by %s)", art.Path, art.Title, art.Size, producer)
}

func formatArtifactsIndexPrompt(artifacts []ArtifactRecord) string {
	if len(artifacts) == 0 {
		return ""
	}
	limit := min(len(artifacts), maxPromptArtifactItems)
	lines := make([]string, 0, limit+2)
	lines = append(lines, "[Project Artifacts]")
	for _, art := range artifacts[:limit] {
		lines = append(lines, formatArtifactPromptItem(art))
	}
	if len(artifacts) > limit {
		lines = append(lines, fmt.Sprintf("...(%d more; call project_artifact_list)", len(artifacts)-limit))
	}
	return strings.Join(lines, "\n")
}

func (m *Manager) BuildProjectKnowledgePromptSection(projectID string) string {
	if m == nil || strings.TrimSpace(projectID) == "" {
		return ""
	}
	memSnap, err := m.ReadProjectMemory(projectID)
	artifacts, artErr := m.ListProjectArtifacts(projectID)
	if err != nil && artErr != nil {
		return ""
	}
	sections := make([]string, 0, 2)
	if memPart := formatBoundedMemoryPrompt(memSnap.Content); memPart != "" {
		sections = append(sections, memPart)
	}
	if artPart := formatArtifactsIndexPrompt(artifacts); artPart != "" {
		sections = append(sections, artPart)
	}
	return strings.Join(sections, "\n\n")
}
