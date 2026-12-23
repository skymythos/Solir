package sessionlog

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

type PromptReplacement struct {
	Revision string
	BlockID  string
	Seq      int64
}

var ErrHistoryChanged = errors.New("conversation changed since it was opened")

func (sum SessionSummary) Revision() string {
	return fmt.Sprintf("%d/%d/%d", sum.Epoch, sum.LastSeq, sum.UpdatedAt.UnixNano())
}

func (s *Store) finishRewriteLocked(id string) error {
	dir := filepath.Join(s.rootDir, id)
	pending := filepath.Join(dir, "rewrite.pending")
	_, err := os.Stat(pending)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := removeSupersededSessionFiles(dir, filepath.Join(s.archiveDir, id)); err != nil {
		return err
	}
	return os.Rename(pending, filepath.Join(dir, "events.0001.jsonl"))
}

func (s *Store) replacePromptLocked(parsed validatedAppendInput, in AppendInput) (EventEnvelope, bool, error) {
	id := string(parsed.sessionID)
	match := in.Replace
	sum := s.summaries[id]
	if sum == nil || sum.Revision() != match.Revision || sum.PendingApproval {
		return EventEnvelope{}, false, ErrHistoryChanged
	}
	if !acceptedReplacement(parsed, in.Run) {
		return EventEnvelope{}, false, errors.New("replacement needs an accepted prompt and a receipt")
	}
	if err := s.checkPhaseLocked(id, in.Run); err != nil {
		return EventEnvelope{}, false, err
	}
	events, err := s.readSessionEventsLocked(parsed.sessionID, 0)
	if err != nil {
		return EventEnvelope{}, false, err
	}
	next, err := priorTurns(events, match)
	if err != nil {
		return EventEnvelope{}, false, err
	}
	payload, uri, err := s.maybeOffloadPayloadLocked(parsed.sessionID, parsed.rawPayload)
	if err != nil {
		return EventEnvelope{}, false, err
	}
	ev := EventEnvelope{
		Run: in.Run, SessionID: id, Epoch: sum.Epoch + 1, Seq: match.Seq, Type: parsed.eventType,
		BlockID: parsed.blockID, BlockKind: parsed.blockKind, IdempotencyKey: parsed.idempotencyKey,
		AttachmentURI: uri, Payload: payload, CreatedAt: time.Now().UTC(),
	}
	next = append(next, ev)
	if err := s.rewriteLocked(id, next); err != nil {
		return EventEnvelope{}, false, err
	}
	s.restoreEventsLocked(sum, next)
	sum.Epoch, sum.UpdatedAt, sum.CLI = ev.Epoch, ev.CreatedAt, parsed.cli
	s.refreshDerivedHistoryLocked(sum, next)
	return ev, false, nil
}

func (s *Store) refreshDerivedHistoryLocked(sum *SessionSummary, next []EventEnvelope) {
	id := sum.ID
	if err := statefile.WriteJSON(filepath.Join(s.rootDir, id, "summary.json"), sum); err != nil {
		slog.Warn("save history summary", "sessionId", id, "err", err)
	}
	if err := s.replaceSessionIndexLocked(sum, next); err != nil {
		slog.Warn("reindex history", "sessionId", id, "err", err)
	}

}

func acceptedReplacement(parsed validatedAppendInput, run *RunFact) bool {
	return run != nil && run.Status == "accepted" && parsed.eventType == "chat.prompt" && parsed.idempotencyKey != ""
}

func priorTurns(events []EventEnvelope, match *PromptReplacement) ([]EventEnvelope, error) {
	for i, ev := range events {
		if ev.Seq != match.Seq {
			continue
		}
		if ev.Type != "chat.prompt" || ev.BlockID != match.BlockID || ev.BlockID == "" {
			break
		}
		return events[:i], nil
	}
	return nil, ErrHistoryChanged
}
