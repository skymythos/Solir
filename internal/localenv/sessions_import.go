package localenv

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	maxSessionImportFileBytes  = 64 << 20
	maxSessionImportCandidates = 100
	maxSessionTitleRunes       = 64
	sessionTimestampMillisMin  = int64(1_000_000_000_000)
)

type ImportedSessionMessage struct {
	Role          string
	Content       string
	TimestampUnix int64
}

type ExternalSessionCandidate struct {
	ID              string
	Source          string
	Title           string
	SourcePath      string
	ProjectCWD      string
	Preview         string
	MessageCount    int32
	UpdatedAtUnix   int64
	AlreadyImported bool
}

type discoveredSessionFile struct {
	id         string
	source     string
	path       string
	modTimeSec int64
}

type parsedExternalSession struct {
	title         string
	projectCWD    string
	updatedAtUnix int64
	messages      []ImportedSessionMessage
}

type rawClaudeLine struct {
	Type      string            `json:"type"`
	CWD       string            `json:"cwd"`
	Timestamp json.RawMessage   `json:"timestamp"`
	Content   json.RawMessage   `json:"content"`
	Message   *rawClaudeMessage `json:"message"`
}

type rawClaudeMessage struct {
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
}

type rawContentBlock struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type rawCodexLine struct {
	Type      string          `json:"type"`
	CWD       string          `json:"cwd"`
	Timestamp json.RawMessage `json:"timestamp"`
	Payload   json.RawMessage `json:"payload"`
}

type rawCodexMetaPayload struct {
	ID        string          `json:"id"`
	CWD       string          `json:"cwd"`
	Timestamp json.RawMessage `json:"timestamp"`
}

type rawCodexItemPayload struct {
	Type    string          `json:"type"`
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
	Message string          `json:"message"`
	Text    string          `json:"text"`
}

type rawAntigravitySession struct {
	Title       string                  `json:"title"`
	CWD         string                  `json:"cwd"`
	ProjectCWD  string                  `json:"projectCwd"`
	ProjectCWDS string                  `json:"project_cwd"`
	ProjectDir  string                  `json:"projectDir"`
	ProjectDirS string                  `json:"project_dir"`
	Workspace   string                  `json:"workspace"`
	LastUpdated json.RawMessage         `json:"lastUpdated"`
	UpdatedAt   json.RawMessage         `json:"updatedAt"`
	UpdatedAtS  json.RawMessage         `json:"updated_at"`
	StartTime   json.RawMessage         `json:"startTime"`
	Messages    []rawAntigravityMessage `json:"messages"`
}

type rawAntigravityMessage struct {
	Role      string            `json:"role"`
	Type      string            `json:"type"`
	Content   json.RawMessage   `json:"content"`
	Text      string            `json:"text"`
	Parts     []rawContentBlock `json:"parts"`
	Timestamp json.RawMessage   `json:"timestamp"`
}

func PreviewExternalSessions(
	homeDir string,
	grant sandbox.DiscoveryGrant,
	sources []string,
	importedIDs map[string]bool,
) ([]ExternalSessionCandidate, error) {
	if !grant.AllowsPathScan() {
		return nil, nil
	}
	cleanHome := strings.TrimSpace(homeDir)
	if cleanHome == "" {
		return nil, nil
	}
	realHome, err := resolveRealHome(cleanHome)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}

	activeSources := normalizeSessionImportSources(sources)
	files := discoverExternalSessionFiles(realHome, activeSources)
	candidates := make([]ExternalSessionCandidate, 0, min(len(files), maxSessionImportCandidates))
	for _, file := range files {
		cand, _, ok := loadCandidateFromFile(realHome, file)
		if !ok {
			continue
		}
		if importedIDs != nil && importedIDs[cand.ID] {
			cand.AlreadyImported = true
		}
		candidates = append(candidates, cand)
	}
	slices.SortFunc(candidates, compareExternalSessionCandidates)
	if len(candidates) > maxSessionImportCandidates {
		candidates = candidates[:maxSessionImportCandidates]
	}
	return candidates, nil
}

func LoadExternalSessionMessages(
	homeDir string,
	grant sandbox.DiscoveryGrant,
	candidateID string,
	sources []string,
) (ExternalSessionCandidate, []ImportedSessionMessage, error) {
	if !grant.AllowsPathScan() {
		return ExternalSessionCandidate{}, nil, errors.New("host discovery permission has not been granted")
	}
	cleanHome := strings.TrimSpace(homeDir)
	if cleanHome == "" {
		return ExternalSessionCandidate{}, nil, errors.New("home directory is required")
	}
	cleanID := strings.TrimSpace(candidateID)
	if cleanID == "" {
		return ExternalSessionCandidate{}, nil, errors.New("candidate_id is required")
	}
	realHome, err := resolveRealHome(cleanHome)
	if err != nil {
		return ExternalSessionCandidate{}, nil, err
	}

	activeSources := normalizeSessionImportSources(sources)
	files := discoverExternalSessionFiles(realHome, activeSources)
	for _, file := range files {
		if file.id != cleanID {
			continue
		}
		cand, msgs, ok := loadCandidateFromFile(realHome, file)
		if !ok {
			return ExternalSessionCandidate{}, nil, fmt.Errorf("external session candidate %q could not be parsed", cleanID)
		}
		return cand, msgs, nil
	}
	return ExternalSessionCandidate{}, nil, fmt.Errorf("external session candidate %q not found: %w", cleanID, os.ErrNotExist)
}

func resolveRealHome(cleanHome string) (string, error) {
	resolved, err := filepath.EvalSymlinks(cleanHome)
	if err != nil {
		return "", err
	}
	return filepath.Clean(resolved), nil
}

func normalizeSessionImportSources(sources []string) []string {
	if len(sources) == 0 {
		return []string{configSourceClaude, configSourceCodex, configSourceAntigravity}
	}
	seen := make(map[string]bool, 3)
	out := make([]string, 0, 3)
	for _, raw := range sources {
		src := canonicalSessionSource(raw)
		if src == "" || seen[src] {
			continue
		}
		seen[src] = true
		out = append(out, src)
	}
	return out
}

func canonicalSessionSource(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case configSourceClaude:
		return configSourceClaude
	case configSourceCodex:
		return configSourceCodex
	case configSourceAntigravity, "agy":
		return configSourceAntigravity
	default:
		return ""
	}
}

func discoverExternalSessionFiles(realHome string, sources []string) []discoveredSessionFile {
	seen := make(map[string]bool)
	var out []discoveredSessionFile
	for _, src := range sources {
		var discovered []discoveredSessionFile
		switch src {
		case configSourceClaude:
			discovered = discoverClaudeSessionFiles(realHome)
		case configSourceCodex:
			discovered = discoverCodexSessionFiles(realHome)
		case configSourceAntigravity:
			discovered = discoverAntigravitySessionFiles(realHome)
		}
		for _, item := range discovered {
			if seen[item.id] {
				continue
			}
			seen[item.id] = true
			out = append(out, item)
		}
	}
	return out
}

func discoverClaudeSessionFiles(realHome string) []discoveredSessionFile {
	root, ok := resolveContainedDir(realHome, filepath.Join(realHome, ".claude", "projects"))
	if !ok {
		return nil
	}
	projects, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var out []discoveredSessionFile
	for _, proj := range projects {
		projDir, dirOK := resolveContainedDir(realHome, filepath.Join(root, proj.Name()))
		if !dirOK {
			continue
		}
		out = append(out, collectMatchingFilesInDir(realHome, configSourceClaude, projDir, "", ".jsonl")...)
	}
	return out
}

func discoverCodexSessionFiles(realHome string) []discoveredSessionFile {
	roots := []string{
		filepath.Join(realHome, ".codex", "sessions"),
		filepath.Join(realHome, ".codex", "archived_sessions"),
	}
	var out []discoveredSessionFile
	for _, candidateRoot := range roots {
		resolvedRoot, ok := resolveContainedDir(realHome, candidateRoot)
		if !ok {
			continue
		}
		out = append(out, walkCodexRolloutFiles(realHome, resolvedRoot)...)
	}
	return out
}

func walkCodexRolloutFiles(realHome, resolvedRoot string) []discoveredSessionFile {
	var out []discoveredSessionFile
	walkErr := filepath.WalkDir(resolvedRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if !isPathContainedIn(realHome, filepath.Clean(path)) {
				return filepath.SkipDir
			}
			return nil
		}
		name := d.Name()
		if !strings.HasPrefix(name, "rollout-") || !strings.HasSuffix(name, ".jsonl") {
			return nil
		}
		if item, ok := buildDiscoveredSessionFile(realHome, configSourceCodex, path); ok {
			out = append(out, item)
		}
		return nil
	})
	if walkErr != nil {
		return out
	}
	return out
}

func discoverAntigravitySessionFiles(realHome string) []discoveredSessionFile {
	out := discoverGeminiTmpSessionFiles(realHome)
	cliSessionsDir := filepath.Join(realHome, ".gemini", "antigravity-cli", "sessions")
	if resolvedDir, ok := resolveContainedDir(realHome, cliSessionsDir); ok {
		out = append(out, collectMatchingFilesInDir(realHome, configSourceAntigravity, resolvedDir, "", ".json")...)
	}
	return out
}

func discoverGeminiTmpSessionFiles(realHome string) []discoveredSessionFile {
	tmpRoot, ok := resolveContainedDir(realHome, filepath.Join(realHome, ".gemini", "tmp"))
	if !ok {
		return nil
	}
	entries, err := os.ReadDir(tmpRoot)
	if err != nil {
		return nil
	}
	var out []discoveredSessionFile
	for _, entry := range entries {
		chatsDir, chatsOK := resolveContainedDir(realHome, filepath.Join(tmpRoot, entry.Name(), "chats"))
		if !chatsOK {
			continue
		}
		out = append(out, collectMatchingFilesInDir(realHome, configSourceAntigravity, chatsDir, "session-", ".json")...)
	}
	return out
}

func collectMatchingFilesInDir(realHome, source, dirPath, prefix, suffix string) []discoveredSessionFile {
	entries, err := os.ReadDir(dirPath)
	if err != nil {
		return nil
	}
	var out []discoveredSessionFile
	for _, entry := range entries {
		name := entry.Name()
		if prefix != "" && !strings.HasPrefix(name, prefix) {
			continue
		}
		if suffix != "" && !strings.HasSuffix(name, suffix) {
			continue
		}
		item, ok := buildDiscoveredSessionFile(realHome, source, filepath.Join(dirPath, name))
		if !ok {
			continue
		}
		out = append(out, item)
	}
	return out
}

func buildDiscoveredSessionFile(realHome, source, path string) (discoveredSessionFile, bool) {
	resolvedPath, info, ok := resolveContainedRegularFile(realHome, path)
	if !ok {
		return discoveredSessionFile{}, false
	}
	rel, err := filepath.Rel(realHome, resolvedPath)
	if err != nil {
		return discoveredSessionFile{}, false
	}
	return discoveredSessionFile{
		id:         buildExternalSessionID(source, filepath.ToSlash(rel)),
		source:     source,
		path:       resolvedPath,
		modTimeSec: max(info.ModTime().Unix(), 0),
	}, true
}

func buildExternalSessionID(source, relSlash string) string {
	sum := sha256.Sum256([]byte(source + "\x00" + relSlash))
	return fmt.Sprintf("extsess:%s:%s", source, hex.EncodeToString(sum[:12]))
}

func resolveContainedDir(realHome, path string) (string, bool) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", false
	}
	clean := filepath.Clean(resolved)
	if !isPathContainedIn(realHome, clean) {
		return "", false
	}
	info, err := os.Stat(clean)
	if err != nil || !info.IsDir() {
		return "", false
	}
	return clean, true
}

func resolveContainedRegularFile(realHome, path string) (string, os.FileInfo, bool) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", nil, false
	}
	clean := filepath.Clean(resolved)
	if !isPathContainedIn(realHome, clean) {
		return "", nil, false
	}
	info, err := os.Stat(clean)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxSessionImportFileBytes {
		return "", nil, false
	}
	return clean, info, true
}

func isPathContainedIn(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return false
	}
	return !filepath.IsAbs(rel)
}

func readBoundedContainedSessionFile(realHome, path string) ([]byte, bool) {
	resolvedPath, _, ok := resolveContainedRegularFile(realHome, path)
	if !ok {
		return nil, false
	}
	f, err := os.Open(resolvedPath)
	if err != nil {
		return nil, false
	}
	defer func() {
		_ = f.Close()
	}()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxSessionImportFileBytes {
		return nil, false
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxSessionImportFileBytes+1))
	if err != nil || len(raw) > maxSessionImportFileBytes {
		return nil, false
	}
	return raw, true
}

func loadCandidateFromFile(
	realHome string,
	file discoveredSessionFile,
) (ExternalSessionCandidate, []ImportedSessionMessage, bool) {
	raw, ok := readBoundedContainedSessionFile(realHome, file.path)
	if !ok {
		return ExternalSessionCandidate{}, nil, false
	}
	var parsed parsedExternalSession
	switch file.source {
	case configSourceClaude:
		parsed = parseClaudeSessionJSONL(raw)
	case configSourceCodex:
		parsed = parseCodexSessionJSONL(raw)
	case configSourceAntigravity:
		parsed = parseAntigravitySessionJSON(raw)
	default:
		return ExternalSessionCandidate{}, nil, false
	}
	if len(parsed.messages) == 0 {
		return ExternalSessionCandidate{}, nil, false
	}
	updatedAt := parsed.updatedAtUnix
	if updatedAt <= 0 {
		updatedAt = file.modTimeSec
	}
	cand := ExternalSessionCandidate{
		ID:            file.id,
		Source:        file.source,
		Title:         buildSessionTitle(parsed.title, parsed.messages, file.path),
		SourcePath:    file.path,
		ProjectCWD:    strings.TrimSpace(parsed.projectCWD),
		Preview:       buildSessionPreview(parsed.messages),
		MessageCount:  clampSessionInt32(len(parsed.messages)),
		UpdatedAtUnix: updatedAt,
	}
	return cand, parsed.messages, true
}

func parseClaudeSessionJSONL(raw []byte) parsedExternalSession {
	var out parsedExternalSession
	for line := range bytes.SplitSeq(raw, []byte("\n")) {
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) == 0 {
			continue
		}
		var entry rawClaudeLine
		if err := json.Unmarshal(trimmed, &entry); err != nil {
			continue
		}
		applyClaudeLine(&out, &entry)
	}
	return out
}

func applyClaudeLine(out *parsedExternalSession, entry *rawClaudeLine) {
	if out.projectCWD == "" && strings.TrimSpace(entry.CWD) != "" {
		out.projectCWD = strings.TrimSpace(entry.CWD)
	}
	ts := parseFlexibleTimestamp(entry.Timestamp)
	if ts > out.updatedAtUnix {
		out.updatedAtUnix = ts
	}
	role := normalizeClaudeRole(entry.Type, entry.Message)
	if role == "" {
		return
	}
	content := extractClaudeMessageText(entry)
	if content == "" {
		return
	}
	out.messages = append(out.messages, ImportedSessionMessage{
		Role:          role,
		Content:       content,
		TimestampUnix: ts,
	})
}

func normalizeClaudeRole(lineType string, msg *rawClaudeMessage) string {
	switch strings.ToLower(strings.TrimSpace(lineType)) {
	case "user":
		return "user"
	case "assistant":
		return "assistant"
	}
	if msg == nil {
		return ""
	}
	switch strings.ToLower(strings.TrimSpace(msg.Role)) {
	case "user":
		return "user"
	case "assistant":
		return "assistant"
	default:
		return ""
	}
}

func extractClaudeMessageText(entry *rawClaudeLine) string {
	if entry.Message != nil && len(entry.Message.Content) > 0 {
		return extractJSONContentText(entry.Message.Content)
	}
	if len(entry.Content) > 0 {
		return extractJSONContentText(entry.Content)
	}
	return ""
}

func parseCodexSessionJSONL(raw []byte) parsedExternalSession {
	var out parsedExternalSession
	for line := range bytes.SplitSeq(raw, []byte("\n")) {
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) == 0 {
			continue
		}
		var entry rawCodexLine
		if err := json.Unmarshal(trimmed, &entry); err != nil {
			continue
		}
		applyCodexLine(&out, &entry)
	}
	return out
}

func applyCodexLine(out *parsedExternalSession, entry *rawCodexLine) {
	if out.projectCWD == "" && strings.TrimSpace(entry.CWD) != "" {
		out.projectCWD = strings.TrimSpace(entry.CWD)
	}
	ts := parseFlexibleTimestamp(entry.Timestamp)
	if ts > out.updatedAtUnix {
		out.updatedAtUnix = ts
	}
	switch strings.ToLower(strings.TrimSpace(entry.Type)) {
	case "session_meta", "turn_context":
		applyCodexMetaPayload(out, entry.Payload)
	case "response_item":
		msg, ok := parseCodexResponseItem(entry.Payload, ts)
		appendCodexMessageDedup(out, msg, ok)
	case "event_msg":
		msg, ok := parseCodexEventMsg(entry.Payload, ts)
		appendCodexMessageDedup(out, msg, ok)
	}
}

func applyCodexMetaPayload(out *parsedExternalSession, rawPayload json.RawMessage) {
	if len(rawPayload) == 0 {
		return
	}
	var meta rawCodexMetaPayload
	if err := json.Unmarshal(rawPayload, &meta); err != nil {
		return
	}
	if out.projectCWD == "" && strings.TrimSpace(meta.CWD) != "" {
		out.projectCWD = strings.TrimSpace(meta.CWD)
	}
	if ts := parseFlexibleTimestamp(meta.Timestamp); ts > out.updatedAtUnix {
		out.updatedAtUnix = ts
	}
}

func parseCodexResponseItem(rawPayload json.RawMessage, ts int64) (ImportedSessionMessage, bool) {
	if len(rawPayload) == 0 {
		return ImportedSessionMessage{}, false
	}
	var item rawCodexItemPayload
	if err := json.Unmarshal(rawPayload, &item); err != nil {
		return ImportedSessionMessage{}, false
	}
	itemType := strings.ToLower(strings.TrimSpace(item.Type))
	if itemType != "" && itemType != "message" {
		return ImportedSessionMessage{}, false
	}
	role := normalizeStandardRole(item.Role)
	if role == "" {
		return ImportedSessionMessage{}, false
	}
	content := firstNonEmpty(extractJSONContentText(item.Content), item.Message, item.Text)
	if content == "" {
		return ImportedSessionMessage{}, false
	}
	return ImportedSessionMessage{Role: role, Content: content, TimestampUnix: ts}, true
}

func parseCodexEventMsg(rawPayload json.RawMessage, ts int64) (ImportedSessionMessage, bool) {
	if len(rawPayload) == 0 {
		return ImportedSessionMessage{}, false
	}
	var item rawCodexItemPayload
	if err := json.Unmarshal(rawPayload, &item); err != nil {
		return ImportedSessionMessage{}, false
	}
	role := normalizeCodexEventRole(item.Type, item.Role)
	if role == "" {
		return ImportedSessionMessage{}, false
	}
	content := firstNonEmpty(item.Message, item.Text, extractJSONContentText(item.Content))
	if content == "" {
		return ImportedSessionMessage{}, false
	}
	return ImportedSessionMessage{Role: role, Content: content, TimestampUnix: ts}, true
}

func normalizeCodexEventRole(eventType, role string) string {
	switch strings.ToLower(strings.TrimSpace(eventType)) {
	case "user_message":
		return "user"
	case "agent_message", "assistant_message":
		return "assistant"
	default:
		return normalizeStandardRole(role)
	}
}

func appendCodexMessageDedup(out *parsedExternalSession, msg ImportedSessionMessage, ok bool) {
	if !ok {
		return
	}
	if n := len(out.messages); n > 0 {
		last := out.messages[n-1]
		if last.Role == msg.Role && last.Content == msg.Content {
			return
		}
	}
	out.messages = append(out.messages, msg)
}

func parseAntigravitySessionJSON(raw []byte) parsedExternalSession {
	var doc rawAntigravitySession
	if err := json.Unmarshal(raw, &doc); err != nil {
		return parsedExternalSession{}
	}
	out := parsedExternalSession{
		title: strings.TrimSpace(doc.Title),
		projectCWD: firstNonEmpty(
			doc.CWD,
			doc.ProjectCWD,
			doc.ProjectCWDS,
			doc.ProjectDir,
			doc.ProjectDirS,
			doc.Workspace,
		),
		updatedAtUnix: maxTimestamp(
			parseFlexibleTimestamp(doc.LastUpdated),
			parseFlexibleTimestamp(doc.UpdatedAt),
			parseFlexibleTimestamp(doc.UpdatedAtS),
			parseFlexibleTimestamp(doc.StartTime),
		),
	}
	for _, m := range doc.Messages {
		role := normalizeAntigravityRole(m.Role, m.Type)
		if role == "" {
			continue
		}
		content := extractAntigravityMessageText(m)
		if content == "" {
			continue
		}
		ts := parseFlexibleTimestamp(m.Timestamp)
		if ts > out.updatedAtUnix {
			out.updatedAtUnix = ts
		}
		out.messages = append(out.messages, ImportedSessionMessage{
			Role:          role,
			Content:       content,
			TimestampUnix: ts,
		})
	}
	return out
}

func normalizeStandardRole(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "user", "human":
		return "user"
	case "assistant":
		return "assistant"
	default:
		return ""
	}
}

func normalizeAntigravityRole(role, msgType string) string {
	for _, candidate := range []string{role, msgType} {
		switch strings.ToLower(strings.TrimSpace(candidate)) {
		case "user", "human":
			return "user"
		case "assistant", "gemini", "model", "agent":
			return "assistant"
		}
	}
	return ""
}

func extractAntigravityMessageText(m rawAntigravityMessage) string {
	if text := extractJSONContentText(m.Content); text != "" {
		return text
	}
	if trimmed := strings.TrimSpace(m.Text); trimmed != "" {
		return trimmed
	}
	return joinTextBlocks(m.Parts)
}

func extractJSONContentText(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return ""
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err == nil {
			return strings.TrimSpace(s)
		}
		return ""
	}
	if trimmed[0] != '[' {
		return ""
	}
	var blocks []rawContentBlock
	if err := json.Unmarshal(trimmed, &blocks); err != nil {
		return ""
	}
	return joinTextBlocks(blocks)
}

func joinTextBlocks(blocks []rawContentBlock) string {
	parts := make([]string, 0, len(blocks))
	for _, blk := range blocks {
		if !isTextContentBlockType(blk.Type) {
			continue
		}
		if text := strings.TrimSpace(blk.Text); text != "" {
			parts = append(parts, text)
		}
	}
	return strings.Join(parts, "\n")
}

func isTextContentBlockType(blockType string) bool {
	switch strings.ToLower(strings.TrimSpace(blockType)) {
	case "", "text", "input_text", "output_text":
		return true
	default:
		return false
	}
}

func parseFlexibleTimestamp(raw json.RawMessage) int64 {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return 0
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return 0
		}
		return parseTimestampString(s)
	}
	return parseTimestampNumber(string(trimmed))
}

func parseTimestampString(raw string) int64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return max(t.Unix(), 0)
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return max(t.Unix(), 0)
	}
	return parseTimestampNumber(s)
}

func parseTimestampNumber(raw string) int64 {
	if v, err := strconv.ParseInt(raw, 10, 64); err == nil {
		return normalizeUnixEpoch(v)
	}
	if f, err := strconv.ParseFloat(raw, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return normalizeUnixEpoch(int64(f))
	}
	return 0
}

func normalizeUnixEpoch(v int64) int64 {
	if v <= 0 {
		return 0
	}
	if v >= sessionTimestampMillisMin {
		return v / 1000
	}
	return v
}

func maxTimestamp(values ...int64) int64 {
	var best int64
	for _, v := range values {
		if v > best {
			best = v
		}
	}
	return best
}

func buildSessionTitle(explicitTitle string, msgs []ImportedSessionMessage, filePath string) string {
	if trimmed := strings.TrimSpace(explicitTitle); trimmed != "" {
		return truncateSessionRunes(trimmed, maxSessionTitleRunes)
	}
	for _, m := range msgs {
		if m.Role == "user" && strings.TrimSpace(m.Content) != "" {
			return truncateSessionRunes(m.Content, maxSessionTitleRunes)
		}
	}
	for _, m := range msgs {
		if strings.TrimSpace(m.Content) != "" {
			return truncateSessionRunes(m.Content, maxSessionTitleRunes)
		}
	}
	stem := strings.TrimSuffix(filepath.Base(filePath), filepath.Ext(filePath))
	return truncateSessionRunes(stem, maxSessionTitleRunes)
}

func buildSessionPreview(msgs []ImportedSessionMessage) string {
	for _, msg := range slices.Backward(msgs) {
		if preview := formatImportPreview(msg.Content); preview != "" {
			return preview
		}
	}
	return ""
}

func truncateSessionRunes(raw string, maxRunes int) string {
	single := strings.Join(strings.Fields(raw), " ")
	runes := []rune(single)
	if len(runes) <= maxRunes {
		return single
	}
	if maxRunes <= 3 {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-3]) + "..."
}

func compareExternalSessionCandidates(a, b ExternalSessionCandidate) int {
	if a.UpdatedAtUnix > b.UpdatedAtUnix {
		return -1
	}
	if a.UpdatedAtUnix < b.UpdatedAtUnix {
		return 1
	}
	return strings.Compare(a.ID, b.ID)
}

func clampSessionInt32(n int) int32 {
	if n > math.MaxInt32 {
		return math.MaxInt32
	}
	if n < math.MinInt32 {
		return math.MinInt32
	}
	return int32(n)
}
