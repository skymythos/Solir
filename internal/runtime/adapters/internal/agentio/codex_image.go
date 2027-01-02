package agentio

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func InlineImage(result json.RawMessage, maxBytes int) []byte {
	if len(result) > base64.StdEncoding.EncodedLen(maxBytes)+2 {
		return nil
	}
	var encoded string
	if json.Unmarshal(result, &encoded) != nil {
		return nil
	}
	data, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil {
		return nil
	}
	return data
}

func SavedImage(home, threadID, path string, maxBytes int64) []byte {
	if !filepath.IsAbs(home) || !filepath.IsAbs(path) || threadID == "" || strings.ContainsAny(threadID, "./\\") {
		return nil
	}
	dir := filepath.Join(home, "generated_images", threadID)
	if filepath.Dir(path) != dir || filepath.Clean(path) != path {
		return nil
	}
	root, err := os.OpenRoot(home)
	if err != nil {
		return nil
	}
	defer func() { _ = root.Close() }()
	images := openImageDir(root, "generated_images")
	if images == nil {
		return nil
	}
	defer func() { _ = images.Close() }()
	thread := openImageDir(images, threadID)
	if thread == nil {
		return nil
	}
	defer func() { _ = thread.Close() }()
	return readImageBytes(thread, filepath.Base(path), maxBytes)
}

func openImageDir(parent *os.Root, name string) *os.Root {
	info, err := parent.Lstat(name)
	if err != nil || !info.IsDir() {
		return nil
	}
	dir, err := parent.OpenRoot(name)
	if err != nil {
		return nil
	}
	opened, err := dir.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		defer func() { _ = dir.Close() }()
		return nil
	}
	return dir
}

func readImageBytes(root *os.Root, name string, maxBytes int64) []byte {
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxBytes {
		return nil
	}
	f, err := root.Open(name)
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil
	}
	return data
}
