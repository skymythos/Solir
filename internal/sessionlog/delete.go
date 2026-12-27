package sessionlog

import (
	"errors"
	"os"
	"path/filepath"
)

func (s *Store) DeleteSessions(sessionIDs []string) error {
	cleanIDs := sanitizeUniqueSessionIDs(sessionIDs)
	if len(cleanIDs) == 0 {
		return nil
	}

	s.mu.Lock()
	for _, sid := range cleanIDs {
		delete(s.summaries, sid)
		delete(s.idemIndex, sid)
		delete(s.threads, sid)
	}
	s.mu.Unlock()

	var errs []error
	for _, sid := range cleanIDs {
		for _, root := range []string{s.rootDir, s.archiveDir} {
			if err := os.RemoveAll(filepath.Join(root, sid)); err != nil {
				errs = append(errs, err)
			}
		}
	}
	if err := s.RebuildDerivedIndex(); err != nil {
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}
