package sessionlog

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
	"io"
	"os"
	"path/filepath"
)

type ResponseFeedback struct {
	BlockID string `json:"blockId"`
	Rating  string `json:"rating"`
	Detail  string `json:"detail,omitempty"`
}

type Notes struct {
	InheritUse bool               `json:"inheritUse,omitempty"`
	Version    string             `json:"-"`
	Receiver   string             `json:"receiver,omitempty"`
	Use        bool               `json:"use,omitempty"`
	Generate   bool               `json:"generate,omitempty"`
	Feedback   []ResponseFeedback `json:"feedback,omitempty"`
}

const maxNotesSize = 1 << 20

func notesVersion(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

func (s *Store) Notes(sessionID string) (Notes, error) {
	id, err := parseSessionID(sessionID)
	if err != nil || sessionID != string(id) {
		return Notes{}, ErrHistoryChanged
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.notesLocked(id)
}

func (s *Store) notesLocked(id validatedSessionID) (Notes, error) {
	root, err := os.OpenRoot(s.rootDir)
	if err != nil {
		return Notes{}, err
	}
	defer func() { _ = root.Close() }()
	file, err := root.Open(filepath.Join(string(id), "notes.json"))
	if errors.Is(err, os.ErrNotExist) {
		return Notes{Version: notesVersion(nil)}, nil
	}
	if err != nil {
		return Notes{}, err
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, maxNotesSize+1))
	if err != nil {
		return Notes{}, err
	}
	var result Notes
	if len(data) > maxNotesSize || json.Unmarshal(data, &result) != nil {
		return Notes{}, errors.New("invalid session notes")
	}
	result.Version = notesVersion(data)
	return result, nil
}

func (s *Store) SaveNotes(sessionID string, next Notes) (Notes, error) {
	id, err := parseSessionID(sessionID)
	if err != nil || sessionID != string(id) {
		return Notes{}, ErrHistoryChanged
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	prior, err := s.notesLocked(id)
	if err != nil {
		return Notes{}, err
	}
	if next.Version != prior.Version {
		return Notes{}, ErrHistoryChanged
	}
	data, err := json.Marshal(next)
	if err != nil {
		return Notes{}, err
	}
	if len(data) > maxNotesSize {
		return Notes{}, errors.New("too many saved notes")
	}
	if err = statefile.Write(filepath.Join(s.rootDir, sessionID, "notes.json"), data, 0o600); err != nil {
		return Notes{}, err
	}
	next.Version = notesVersion(data)
	return next, nil
}
