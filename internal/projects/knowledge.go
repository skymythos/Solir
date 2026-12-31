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

	"github.com/SkyMythos-ai/skybot/internal/projects/knowledge"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const knowledgeSections = 3
const projectMemoryHeading = knowledge.Heading
const MissingMemoryRevision = "absent"

const (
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

func (m *Manager) withProjectMemory(projectID string, operation func(string) (ProjectMemorySnapshot, error)) (ProjectMemorySnapshot, error) {
	id := strings.TrimSpace(projectID)
	if id == "" {
		return ProjectMemorySnapshot{}, errors.New("project_id is required")
	}
	lock := m.knowledgeLock(id)
	lock.Lock()
	defer lock.Unlock()
	return operation(m.memoryPath(id))
}

func (m *Manager) ReadProjectMemory(projectID string) (ProjectMemorySnapshot, error) {
	return m.withProjectMemory(projectID, readProjectMemorySnapshot)
}

func writeProjectMemoryLocked(memPath, content, expectedRevision string) (ProjectMemorySnapshot, error) {
	current, err := readProjectMemorySnapshot(memPath)
	if err != nil {
		return ProjectMemorySnapshot{}, err
	}
	if expectedRevision == MissingMemoryRevision && current.Revision == "" {
		expectedRevision = ""
	}
	if expectedRevision != "" && current.Revision != expectedRevision {
		return ProjectMemorySnapshot{}, ErrRevisionConflict
	}
	if err := knowledge.CheckInstructions(current.Content, content); err != nil {
		return ProjectMemorySnapshot{}, err
	}
	if err := statefile.Write(memPath, []byte(content), 0o600); err != nil {
		return ProjectMemorySnapshot{}, err
	}
	return readProjectMemorySnapshot(memPath)
}

func (m *Manager) WriteProjectMemory(projectID, content, expectedRevision string) (ProjectMemorySnapshot, error) {
	revision := strings.TrimSpace(expectedRevision)
	return m.withProjectMemory(projectID, func(memPath string) (ProjectMemorySnapshot, error) {
		return writeProjectMemoryLocked(memPath, content, revision)
	})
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
		return projectMemoryHeading + "\n\n" + section
	}
	for line := range strings.Lines(trimmed) {
		if strings.TrimRight(line, "\r\n") == projectMemoryHeading {
			return trimmed + "\n\n" + section
		}
	}
	return trimmed + "\n\n" + projectMemoryHeading + "\n\n" + section
}

func (m *Manager) AppendProjectMemory(projectID, entry, producerLabel string) (ProjectMemorySnapshot, error) {
	return m.withProjectMemory(projectID, func(memPath string) (ProjectMemorySnapshot, error) {
		trimmedEntry := strings.TrimSpace(entry)
		if trimmedEntry == "" {
			return ProjectMemorySnapshot{}, errors.New("memory content is required")
		}
		current, err := readProjectMemorySnapshot(memPath)
		if err != nil {
			return ProjectMemorySnapshot{}, err
		}
		nextContent := formatAttributedMemoryAppend(current.Content, trimmedEntry, producerLabel)
		return writeProjectMemoryLocked(memPath, nextContent, current.Revision)
	})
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
	return statefile.WriteJSON(indexPath, doc)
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
	lock := m.knowledgeLock(id)
	lock.Lock()
	defer lock.Unlock()
	return m.listProjectArtifactsLocked(id)
}

func (m *Manager) WriteProjectArtifact(projectID, relPath, title, producerThreadID, producerTitle string, data []byte) (ArtifactRecord, error) {
	id := strings.TrimSpace(projectID)
	if id == "" {
		return ArtifactRecord{}, errors.New("project_id is required")
	}
	lock := m.knowledgeLock(id)
	lock.Lock()
	defer lock.Unlock()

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
	lock := m.knowledgeLock(id)
	lock.Lock()
	defer lock.Unlock()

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
	lock := m.knowledgeLock(id)
	lock.Lock()
	defer lock.Unlock()

	if err := m.DeleteWorkspacePath(id, string(scopeArtifacts), "", trimmedPath); err != nil {
		return err
	}
	idxPath := m.artifactsIndexPath(id)
	doc := readArtifactsIndex(idxPath)
	cleaned := filepath.ToSlash(filepath.Clean(trimmedPath))
	delete(doc.Items, trimmedPath)
	delete(doc.Items, cleaned)
	return writeArtifactsIndex(idxPath, doc)
}

func (s ProjectMemorySnapshot) DecisionContext() string {
	return knowledge.DecisionContext(s.Content)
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

func (m *Manager) Inputs(projectID string) knowledge.Inputs {
	return knowledge.NewInputs(m.projectDir(projectID), m.knowledgeLock(projectID))
}

func (m *Manager) ProjectArtifactContext(projectID string) (string, error) {
	artifacts, err := m.ListProjectArtifacts(projectID)
	if err != nil {
		return "", err
	}
	inputs, err := m.Inputs(projectID).Prompt()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(inputs + "\n\n" + formatArtifactsIndexPrompt(artifacts)), nil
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
	sections := make([]string, 0, knowledgeSections)
	if memPart := memSnap.DecisionContext(); memPart != "" {
		sections = append(sections, "[Project Memory]\n"+memPart)
	}
	if inputs, err := m.Inputs(projectID).Prompt(); err == nil && inputs != "" {
		sections = append(sections, inputs)
	}
	if artPart := formatArtifactsIndexPrompt(artifacts); artPart != "" {
		sections = append(sections, artPart)
	}
	return strings.Join(sections, "\n\n")
}
