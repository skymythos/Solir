package sessionlog

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"strings"
)

func validDigest(name string) bool {
	if len(name) != sha256.Size*2 || name != strings.ToLower(name) {
		return false
	}
	_, err := hex.DecodeString(name)
	return err == nil
}

func digestOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func privateDirectory(parent *os.Root, name string, create bool) (*os.Root, error) {
	if create {
		if err := parent.Mkdir(name, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
	}
	expected, err := parent.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !expected.IsDir() {
		return nil, os.ErrInvalid
	}
	dir, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	actual, err := dir.Stat(".")
	if err != nil || !os.SameFile(expected, actual) {
		defer func() { _ = dir.Close() }()
		return nil, os.ErrInvalid
	}
	return dir, nil
}

func (s *Store) digestDirectory(id validatedSessionID, folder string, create bool) (*os.Root, error) {
	root, err := os.OpenRoot(s.rootDir)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	session, err := privateDirectory(root, string(id), create)
	if err != nil {
		return nil, err
	}
	defer func() { _ = session.Close() }()
	return privateDirectory(session, folder, create)
}

func readDigestFile(root *os.Root, digest string, limit int64) ([]byte, error) {
	if !validDigest(digest) {
		return nil, os.ErrInvalid
	}
	expected, err := root.Lstat(digest)
	if err != nil {
		return nil, err
	}
	if !expected.Mode().IsRegular() || expected.Size() <= 0 || expected.Size() > limit {
		return nil, os.ErrInvalid
	}
	file, err := root.Open(digest)
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	actual, err := file.Stat()
	if err != nil || !os.SameFile(expected, actual) {
		return nil, os.ErrInvalid
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) != expected.Size() || digestOf(data) != digest {
		return nil, os.ErrInvalid
	}
	return data, nil
}

func writeDigestFile(root *os.Root, digest string, data []byte) error {
	if _, err := root.Lstat(digest); !errors.Is(err, os.ErrNotExist) {
		if err != nil {
			return err
		}
		_, err = readDigestFile(root, digest, int64(len(data)))
		return err
	}
	name := ".solir-" + rand.Text() + ".tmp"
	file, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_ = file.Close()
			_ = root.Remove(name)
		}
	}()
	if _, err = file.Write(data); err != nil {
		return err
	}
	if err = file.Sync(); err != nil {
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	if err = root.Rename(name, digest); err != nil {
		return err
	}
	committed = true
	return nil
}
