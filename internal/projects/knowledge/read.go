package knowledge

import (
	"bytes"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const inputPageSize = 384 << 10

func (s Inputs) read(items catalog, path, revision string, offset int64) (out Result, err error) {
	item, ok := items[strings.ToLower(path)]
	if !ok || item.Path != path || item.Revision != revision {
		return Result{}, ErrConflict
	}
	if offset < 0 || offset > item.Size {
		return Result{}, ErrBatch
	}
	batch, name, _ := strings.Cut(item.Revision, "-")
	f, err := os.OpenInRoot(s.dir, filepath.Join(batch, name))
	if err != nil {
		return Result{}, err
	}
	defer func() { err = errors.Join(err, f.Close()) }()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != item.Size {
		return Result{}, ErrConflict
	}
	return readPage(f, item, offset)
}

func readPage(f *os.File, item Input, offset int64) (Result, error) {
	data := make([]byte, min(item.Size-offset, inputPageSize))
	if _, err := f.ReadAt(data, offset); err != nil {
		return Result{}, err
	}
	truncated := item.Size > offset+int64(len(data))
	if truncated {
		data = completeText(data)
	}
	text, binary := preview(data)
	if binary {
		text = base64.StdEncoding.EncodeToString(data)
	}
	return Result{Files: []Input{item}, Preview: text, Binary: binary, Truncated: truncated, Next: offset + int64(len(data))}, nil
}

func completeText(data []byte) []byte {
	if utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return data
	}
	for n := 1; n < utf8.UTFMax && n < len(data); n++ {
		tail := data[len(data)-n:]
		if !utf8.FullRune(tail) && utf8.Valid(data[:len(data)-n]) {
			return data[:len(data)-n]
		}
	}
	return data
}

func (s Inputs) AgentPage(path, revision string, offset int64, scrub func(string) string) (map[string]any, error) {
	page, err := s.Apply(Request{Action: Read, Files: []Input{{Path: path, Revision: revision}}, Offset: offset})
	if err != nil {
		return nil, err
	}
	encoding, text := "utf8", page.Preview
	if page.Binary {
		encoding = "base64"
	} else {
		text = scrub(text)
	}
	return map[string]any{
		"path": path, "revision": revision, "encoding": encoding,
		"content": text, "truncated": page.Truncated, "next_offset": page.Next,
	}, nil
}

func (s Inputs) List() ([]Input, error) {
	result, err := s.Apply(Request{Action: List})
	return result.Files, err
}
