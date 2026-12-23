package sessionlog

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	bolt "go.etcd.io/bbolt"

	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const (
	// MaxInlinePayloadBytes enforces INV-08: payloads larger than 64 KiB are
	// offloaded to attachments/<sha256> and replaced with a solir:// handle.
	MaxInlinePayloadBytes = 64 * 1024

	// DefaultShardMaxEvents rotates events.0001.jsonl -> events.0002.jsonl.
	DefaultShardMaxEvents = 2000
)

// StreamBlockKind enumerates the canonical Stave UI block types.
type StreamBlockKind string

const (
	BlockText     StreamBlockKind = "text"
	BlockThinking StreamBlockKind = "thinking"
	BlockToolCall StreamBlockKind = "tool_call"
	BlockDiff     StreamBlockKind = "diff"
	BlockApproval StreamBlockKind = "approval"
	BlockArtifact StreamBlockKind = "artifact"
	BlockNotice   StreamBlockKind = "notice"
	BlockA2UI     StreamBlockKind = "a2ui"
)

type EventEnvelope struct {
	SourceTurn     *SourceTurn     `json:"sourceTurn,omitempty"`
	Origin         *Origin         `json:"origin,omitempty"`
	Run            *RunFact        `json:"run,omitempty"`
	SessionID      string          `json:"sessionId"`
	Epoch          int64           `json:"epoch"`
	Seq            int64           `json:"seq"`
	Type           string          `json:"type"`
	BlockID        string          `json:"blockId,omitempty"`
	BlockKind      StreamBlockKind `json:"blockKind,omitempty"`
	IdempotencyKey string          `json:"idempotencyKey,omitempty"`
	AttachmentURI  string          `json:"attachmentUri,omitempty"`
	Payload        json.RawMessage `json:"payload,omitempty"`
	CreatedAt      time.Time       `json:"createdAt"`
}

// SessionSummary lives in sessions/<id>/summary.json so sidebar rendering never
// scans full JSONL logs (zero SQLite, instant startup).
type SessionSummary struct {
	ID              string    `json:"id"`
	Title           string    `json:"title"`
	ProjectID       string    `json:"projectId,omitempty"`
	CLI             string    `json:"cli"`
	Epoch           int64     `json:"epoch"`
	LastSeq         int64     `json:"lastSeq"`
	EventCount      int       `json:"eventCount"`
	PendingApproval bool      `json:"pendingApproval"`
	UpdatedAt       time.Time `json:"updatedAt"`
	CreatedAt       time.Time `json:"createdAt"`
}

// AppendInput describes an event to append to a session's JSONL log.
type AppendInput struct {
	Replace        *PromptReplacement
	Run            *RunFact
	SessionID      string
	Title          string
	ProjectID      string
	CLI            string
	Type           string
	BlockID        string
	BlockKind      StreamBlockKind
	IdempotencyKey string
	Payload        any
}

type Store struct {
	rewriteErrors  map[string]error
	threads        map[string]*ThreadHistory
	mu             sync.RWMutex
	homeDir        string
	rootDir        string
	archiveDir     string
	indexPath      string
	shardMaxEvents int
	epoch          int64
	summaries      map[string]*SessionSummary
	idemIndex      map[string]map[string]EventEnvelope
	indexMu        sync.Mutex
	indexDB        *bolt.DB
}

func Open(homeDir string) (*Store, error) {
	sessionsDir := filepath.Join(homeDir, "sessions")
	archiveDir := filepath.Join(homeDir, "archive")
	indexDir := filepath.Join(homeDir, "index")
	for _, dir := range []string{sessionsDir, archiveDir, indexDir} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, fmt.Errorf("create sessionlog dir %s: %w", dir, err)
		}
	}
	s := &Store{
		threads:        make(map[string]*ThreadHistory),
		homeDir:        homeDir,
		rootDir:        sessionsDir,
		archiveDir:     archiveDir,
		indexPath:      filepath.Join(indexDir, "sessions.bbolt"),
		shardMaxEvents: DefaultShardMaxEvents,
		epoch:          time.Now().UTC().Unix(),
		summaries:      make(map[string]*SessionSummary),
		idemIndex:      make(map[string]map[string]EventEnvelope),
	}
	if err := s.rebuildIndex(); err != nil {
		return nil, err
	}
	if err := s.RebuildDerivedIndex(); err != nil {
		slog.Warn("rebuild derived session index failed", "path", s.indexPath, "err", err)
	}
	return s, nil
}

func (s *Store) Close() error {
	s.indexMu.Lock()
	defer s.indexMu.Unlock()
	if s.indexDB == nil {
		return nil
	}
	db := s.indexDB
	s.indexDB = nil
	return db.Close()
}

func (s *Store) Summary(sessionID string) (SessionSummary, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	sum := s.summaries[sessionID]
	if sum == nil {
		return SessionSummary{}, false
	}
	return *sum, true
}

func (s *Store) RecordedEvent(sessionID, key string) (EventEnvelope, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	event, found := s.idemIndex[sessionID][strings.TrimSpace(key)]
	return event, found
}

// ListSummaries returns all sessions sorted by UpdatedAt descending.
func (s *Store) ListSummaries() []SessionSummary {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]SessionSummary, 0, len(s.summaries))
	for _, sum := range s.summaries {
		out = append(out, *sum)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].UpdatedAt.Equal(out[j].UpdatedAt) {
			return out[i].ID < out[j].ID
		}
		return out[i].UpdatedAt.After(out[j].UpdatedAt)
	})
	return out
}

// validatedSessionID is a sanitized, non-empty session identifier parsed once at L0.
type validatedSessionID string

func parseSessionID(raw string) (validatedSessionID, error) {
	id := sanitizeID(raw)
	if id == "" {
		return "", errors.New("invalid sessionId")
	}
	return validatedSessionID(id), nil
}

// validatedAppendInput is parsed and normalized once at Store.Append L0.
type validatedAppendInput struct {
	sessionID      validatedSessionID
	title          string
	projectID      string
	cli            string
	eventType      string
	blockID        string
	blockKind      StreamBlockKind
	idempotencyKey string
	rawPayload     json.RawMessage
}

func parseAppendInput(in AppendInput) (validatedAppendInput, error) {
	sessionID := sanitizeID(in.SessionID)
	if sessionID == "" {
		return validatedAppendInput{}, errors.New("sessionId is required")
	}
	eventType := strings.TrimSpace(in.Type)
	if eventType == "" {
		return validatedAppendInput{}, errors.New("event type is required")
	}
	rawPayload, err := marshalPayload(in.Payload)
	if err != nil {
		return validatedAppendInput{}, fmt.Errorf("marshal payload: %w", err)
	}
	return validatedAppendInput{
		sessionID:      validatedSessionID(sessionID),
		title:          strings.TrimSpace(in.Title),
		projectID:      strings.TrimSpace(in.ProjectID),
		cli:            strings.TrimSpace(in.CLI),
		eventType:      eventType,
		blockID:        strings.TrimSpace(in.BlockID),
		blockKind:      in.BlockKind,
		idempotencyKey: strings.TrimSpace(in.IdempotencyKey),
		rawPayload:     rawPayload,
	}, nil
}

// Append writes a new causal event with strictly monotonic seq. Duplicate
// idempotencyKey calls return the previously committed envelope without duplicating.
func (s *Store) Append(in AppendInput) (EventEnvelope, bool, error) {
	parsed, err := parseAppendInput(in)
	if err != nil {
		return EventEnvelope{}, false, err
	}
	sidStr := string(parsed.sessionID)

	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.rewriteErrors[sidStr]; err != nil {
		return EventEnvelope{}, false, err
	}
	if parsed.idempotencyKey != "" {
		if existing, ok := s.idemIndex[sidStr][parsed.idempotencyKey]; ok {
			return existing, true, nil
		}
	}

	if in.Replace != nil {
		return s.replacePromptLocked(parsed, in)
	}
	return s.appendLocked(parsed, in)
}

func (s *Store) appendLocked(parsed validatedAppendInput, in AppendInput) (EventEnvelope, bool, error) {
	sidStr := string(parsed.sessionID)
	if in.Run != nil {
		if err := s.checkPhaseLocked(sidStr, in.Run); err != nil {
			return EventEnvelope{}, false, err
		}
	}
	sessionDir := filepath.Join(s.rootDir, sidStr)
	if err := os.MkdirAll(sessionDir, 0o700); err != nil {
		return EventEnvelope{}, false, err
	}

	now := time.Now().UTC()
	sum := s.nextSummaryLocked(parsed, now)
	finalPayload, attachmentURI, err := s.maybeOffloadPayloadLocked(parsed.sessionID, parsed.rawPayload)
	if err != nil {
		return EventEnvelope{}, false, err
	}

	sum.LastSeq++
	if !strings.HasPrefix(parsed.eventType, "run.") {
		sum.EventCount++
	}
	sum.UpdatedAt = now
	updateApprovalFlag(sum, parsed.eventType)

	env := EventEnvelope{
		Run:            in.Run,
		SessionID:      sidStr,
		Epoch:          sum.Epoch,
		Seq:            sum.LastSeq,
		Type:           parsed.eventType,
		BlockID:        parsed.blockID,
		BlockKind:      parsed.blockKind,
		IdempotencyKey: parsed.idempotencyKey,
		AttachmentURI:  attachmentURI,
		Payload:        finalPayload,
		CreatedAt:      now,
	}

	if err := s.persistEventLocked(sessionDir, sum, env); err != nil {
		return EventEnvelope{}, false, err
	}
	s.summaries[sidStr] = sum
	s.recordIdempotencyLocked(sidStr, env)
	if summaryErr := statefile.WriteJSON(filepath.Join(sessionDir, "summary.json"), sum); summaryErr != nil {
		slog.Warn("update derived session summary failed", "sessionId", sidStr, "err", summaryErr)
	}
	if idxErr := s.syncEventToBboltLocked(sum, env); idxErr != nil {
		slog.Warn("sync session event to derived index failed", "sessionId", sidStr, "err", idxErr)
	}
	return env, false, nil
}

func (s *Store) nextSummaryLocked(in validatedAppendInput, now time.Time) *SessionSummary {
	sid := string(in.sessionID)
	prev, ok := s.summaries[sid]
	if !ok {
		cli := in.cli
		if cli == "" {
			cli = "auto"
		}
		title := in.title
		if title == "" {
			title = "New Session"
		}
		return &SessionSummary{
			ID:        sid,
			Title:     title,
			ProjectID: in.projectID,
			CLI:       cli,
			Epoch:     s.epoch,
			CreatedAt: now,
			UpdatedAt: now,
		}
	}
	sum := *prev
	if in.title != "" {
		sum.Title = in.title
	}
	if in.cli != "" {
		sum.CLI = in.cli
	}
	return &sum
}

func (s *Store) maybeOffloadPayloadLocked(sessionID validatedSessionID, raw []byte) (json.RawMessage, string, error) {
	if len(raw) <= MaxInlinePayloadBytes {
		return raw, "", nil
	}
	digest, err := s.writeAttachmentLocked(sessionID, raw)
	if err != nil {
		return nil, "", fmt.Errorf("offload large payload: %w", err)
	}
	uri := fmt.Sprintf("solir://attachments/%s/%s", sessionID, digest)
	meta, err := json.Marshal(map[string]any{
		"offloaded":     true,
		"bytes":         len(raw),
		"sha256":        digest,
		"attachmentUri": uri,
	})
	if err != nil {
		return nil, "", fmt.Errorf("marshal offloaded metadata: %w", err)
	}
	return meta, uri, nil
}

func updateApprovalFlag(sum *SessionSummary, eventType string) {
	switch eventType {
	case "approval.requested":
		sum.PendingApproval = true
	case "approval.resolved":
		sum.PendingApproval = false
	}
}

func (s *Store) persistEventLocked(sessionDir string, sum *SessionSummary, env EventEnvelope) error {
	shardNum := int((sum.LastSeq-1)/int64(s.shardMaxEvents)) + 1
	shardPath := filepath.Join(sessionDir, fmt.Sprintf("events.%04d.jsonl", shardNum))
	line, err := json.Marshal(env)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(shardPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	_, writeErr := f.Write(append(line, '\n'))
	if writeErr == nil && env.Run != nil {
		writeErr = f.Sync()
	}
	closeErr := f.Close()
	if writeErr != nil {
		return writeErr
	}
	return closeErr
}

func (s *Store) recordIdempotencyLocked(sessionID string, env EventEnvelope) {
	s.indexHistoryLocked(sessionID, env)
	if env.IdempotencyKey == "" {
		return
	}
	if s.idemIndex[sessionID] == nil {
		s.idemIndex[sessionID] = make(map[string]EventEnvelope)
	}
	s.idemIndex[sessionID][env.IdempotencyKey] = env
}

// Replay reads events strictly after sinceSeq from both archived .jsonl.zst and active .jsonl shards.
func (s *Store) Replay(sessionID string, sinceSeq int64) ([]EventEnvelope, error) {
	sid, err := parseSessionID(sessionID)
	if err != nil {
		return nil, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	events, err := s.readSessionEventsLocked(sid, sinceSeq)
	return slices.DeleteFunc(events, func(e EventEnvelope) bool { return strings.HasPrefix(e.Type, "run.") }), err
}

func (s *Store) readSessionEventsLocked(sessionID validatedSessionID, sinceSeq int64) ([]EventEnvelope, error) {
	if err := s.rewriteErrors[string(sessionID)]; err != nil {
		return nil, err
	}
	out := make([]EventEnvelope, 0)
	archivedEvents, err := s.readArchivedShardsLocked(sessionID, sinceSeq)
	if err != nil {
		return nil, err
	}
	out = append(out, archivedEvents...)

	sessionDir := filepath.Join(s.rootDir, string(sessionID))
	shards, err := listShardFiles(sessionDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return out, nil
		}
		return nil, err
	}
	for _, shard := range shards {
		evs, err := readShardFile(shard)
		if err != nil {
			return nil, err
		}
		out = appendAfterSeq(out, evs, sinceSeq)
	}
	return out, nil
}

func (s *Store) ReadAttachment(sessionID, digest string) ([]byte, error) {
	sessionID = sanitizeID(sessionID)
	digest = sanitizeHex(digest)
	if sessionID == "" || digest == "" {
		return nil, errors.New("invalid attachment coordinates")
	}
	path := filepath.Join(s.rootDir, sessionID, "attachments", digest)
	return os.ReadFile(path)
}

func (s *Store) StoreAttachment(sessionID string, data []byte) (digest, uri string, err error) {
	sid, err := parseSessionID(sessionID)
	if err != nil {
		return "", "", err
	}
	if len(data) == 0 {
		return "", "", errors.New("attachment content is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	digest, err = s.writeAttachmentLocked(sid, data)
	if err != nil {
		return "", "", err
	}
	uri = fmt.Sprintf("solir://attachments/%s/%s", sid, digest)
	return digest, uri, nil
}

func (s *Store) ResolveAttachmentURI(owner, uri string) (digest, path string, err error) {
	raw, ok := strings.CutPrefix(uri, "solir://attachments/"+owner+"/")
	if !ok || sanitizeID(owner) == "" || sanitizeHex(raw) != raw || raw == "" {
		return "", "", errors.New("invalid attachment for this session")
	}
	path = filepath.Join(s.rootDir, owner, "attachments", raw)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return "", "", errors.New("attachment not found")
	}
	return raw, path, nil
}

func (s *Store) writeAttachmentLocked(sessionID validatedSessionID, data []byte) (string, error) {
	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	attachDir := filepath.Join(s.rootDir, string(sessionID), "attachments")
	if err := os.MkdirAll(attachDir, 0o700); err != nil {
		return "", err
	}
	target := filepath.Join(attachDir, digest)
	if _, err := os.Stat(target); err == nil {
		return digest, nil
	}
	tmp := target + ".tmp"
	committed := false
	defer func() {
		if !committed {
			_ = os.Remove(tmp)
		}
	}()
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, target); err != nil {
		return "", err
	}
	committed = true
	return digest, nil
}

func (s *Store) rebuildIndex() error {
	entries, err := os.ReadDir(s.rootDir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		if err := s.rebuildSessionDir(entry.Name()); err != nil {
			return fmt.Errorf("restore session %s: %w", entry.Name(), err)
		}
	}
	return nil
}

func (s *Store) rebuildSessionDir(id string) error {
	if err := s.finishRewriteLocked(id); err != nil {
		return err
	}
	events, err := s.readSessionEventsLocked(validatedSessionID(id), 0)
	if err != nil {
		return err
	}
	var sum SessionSummary
	raw, readErr := os.ReadFile(filepath.Join(s.rootDir, id, "summary.json"))
	if readErr != nil || json.Unmarshal(raw, &sum) != nil || sum.ID != id {
		if len(events) == 0 {
			return nil
		}
		sum = SessionSummary{ID: id, Title: id, CLI: "auto", Epoch: events[0].Epoch, CreatedAt: events[0].CreatedAt}
	}
	if len(events) > 0 && (events[len(events)-1].Seq > sum.LastSeq || events[len(events)-1].Epoch > sum.Epoch) {
		sum.Epoch = max(sum.Epoch, events[len(events)-1].Epoch)
		sum.UpdatedAt = events[len(events)-1].CreatedAt
	}
	s.restoreEventsLocked(&sum, events)
	s.summaries[id] = &sum
	return nil
}

func (s *Store) restoreEventsLocked(sum *SessionSummary, events []EventEnvelope) {
	delete(s.idemIndex, sum.ID)
	delete(s.threads, sum.ID)
	sum.EventCount = 0
	sum.PendingApproval = false
	sum.LastSeq = 0
	for _, ev := range events {
		if !strings.HasPrefix(ev.Type, "run.") {
			sum.EventCount++
		}
		s.recordIdempotencyLocked(sum.ID, ev)
		sum.LastSeq = max(sum.LastSeq, ev.Seq)
		updateApprovalFlag(sum, ev.Type)
	}
}

func listShardFiles(sessionDir string) ([]string, error) {
	entries, err := os.ReadDir(sessionDir)
	if err != nil {
		return nil, err
	}
	type numbered struct {
		num  int
		path string
	}
	var items []numbered
	for _, e := range entries {
		name := e.Name()
		if !strings.HasPrefix(name, "events.") || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		mid := strings.TrimSuffix(strings.TrimPrefix(name, "events."), ".jsonl")
		n, err := strconv.Atoi(mid)
		if err != nil {
			continue
		}
		items = append(items, numbered{num: n, path: filepath.Join(sessionDir, name)})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].num < items[j].num })
	out := make([]string, len(items))
	for i, it := range items {
		out[i] = it.path
	}
	return out, nil
}

func readShardFile(path string) ([]EventEnvelope, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	return scanEvents(f)
}

func scanEvents(reader io.Reader) ([]EventEnvelope, error) {
	var out []EventEnvelope
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var ev EventEnvelope
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			continue // Tolerate torn final line on hard crash
		}
		out = append(out, ev)
	}
	return out, scanner.Err()
}

func marshalPayload(v any) (json.RawMessage, error) {
	if v == nil {
		return json.RawMessage(`{}`), nil
	}
	if raw, ok := v.(json.RawMessage); ok {
		if len(raw) == 0 {
			return json.RawMessage(`{}`), nil
		}
		return raw, nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(b), nil
}

func sanitizeID(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "." || strings.ContainsAny(raw, "/\\\x00\r\n") || strings.Contains(raw, "..") {
		return ""
	}
	return raw
}

func sanitizeHex(raw string) string {
	raw = strings.TrimSpace(raw)
	if len(raw) != 64 {
		return ""
	}
	for _, r := range raw {
		if (r < '0' || r > '9') && (r < 'a' || r > 'f') {
			return ""
		}
	}
	return raw
}
