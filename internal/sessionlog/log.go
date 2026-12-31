package sessionlog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	bolt "go.etcd.io/bbolt"

	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const (
	EventRunOrigin         = "run.origin"
	EventApprovalRequested = "approval.requested"
	EventApprovalResolved  = "approval.resolved"
	EventChatPrompt        = "chat.prompt"
	EventRunStopped        = "run.stopped"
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
	Restored       bool            `json:"restored,omitempty"`
	Responses      []string        `json:"responses,omitempty"`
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

func (s *Store) InitialEpoch() int64 {
	return s.epoch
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

func (in validatedAppendInput) matchesNotice(event EventEnvelope) bool {
	if in.blockKind != BlockNotice && event.BlockKind != BlockNotice {
		return true
	}
	if event.Restored || event.BlockKind != in.blockKind || event.BlockID != in.blockID || event.Type != in.eventType || event.SessionID != string(in.sessionID) {
		return false
	}
	if event.AttachmentURI != "" {
		return event.AttachmentURI == "solir://attachments/"+event.SessionID+"/"+digestOf(in.rawPayload)
	}
	return bytes.Equal(event.Payload, in.rawPayload)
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
			if !parsed.matchesNotice(existing) {
				return EventEnvelope{}, false, errors.New("notice key already used for another result")
			}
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
	case EventApprovalRequested:
		sum.PendingApproval = true
	case EventApprovalResolved:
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
	if writeErr == nil && (env.Run != nil || env.BlockKind == BlockNotice && env.IdempotencyKey != "") {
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
