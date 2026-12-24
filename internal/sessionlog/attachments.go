package sessionlog

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
)

const maxAttachmentBytes = 16 << 20

func (s *Store) ReadAttachment(sessionID, digest string) ([]byte, error) {
	id, err := parseSessionID(sessionID)
	if err != nil || string(id) != sessionID {
		return nil, errors.New("invalid attachment owner")
	}
	root, err := s.digestDirectory(id, "attachments", false)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	return readDigestFile(root, digest, maxAttachmentBytes)
}

func (s *Store) ReadAttachmentURI(owner, uri string) ([]byte, error) {
	digest, ok := strings.CutPrefix(uri, "solir://attachments/"+owner+"/")
	if !ok {
		return nil, errors.New("invalid attachment for this session")
	}
	return s.ReadAttachment(owner, digest)
}

func (s *Store) ResolveAttachmentURI(owner, uri string) (digest, path string, err error) {
	if _, err = s.ReadAttachmentURI(owner, uri); err != nil {
		return "", "", err
	}
	digest = filepath.Base(uri)
	return digest, filepath.Join(s.rootDir, owner, "attachments", digest), nil
}

func (s *Store) StoreAttachment(sessionID string, data []byte) (digest, uri string, err error) {
	id, err := parseSessionID(sessionID)
	if err != nil || string(id) != sessionID {
		return "", "", errors.New("invalid attachment owner")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	digest, err = s.writeAttachmentLocked(id, data)
	if err != nil {
		return "", "", err
	}
	return digest, fmt.Sprintf("solir://attachments/%s/%s", id, digest), nil
}

func (s *Store) writeAttachmentLocked(id validatedSessionID, data []byte) (string, error) {
	if len(data) == 0 || len(data) > maxAttachmentBytes {
		return "", errors.New("invalid attachment length")
	}
	root, err := s.digestDirectory(id, "attachments", true)
	if err != nil {
		return "", err
	}
	defer func() { _ = root.Close() }()
	digest := digestOf(data)
	if err = writeDigestFile(root, digest, data); err != nil {
		return "", err
	}
	return digest, nil
}
