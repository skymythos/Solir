package office

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"io"
	"path"
	"strings"

	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const maxArchiveEntries = 1024

const (
	maxArchive = 8 << 20
	maxPart    = 8 << 20
	maxTotal   = 32 << 20
	maxValues  = 32_000
	maxText    = 2 << 20
)

var ErrUnsupported = errors.New("unsupported or malformed document")
var ErrInvalidEdit = errors.New("document change is not available")

type Book struct {
	Document  *pb.OfficeDocument
	Redacted  bool
	archive   *zip.Reader
	parts     map[string]*zip.File
	reads     map[string][]byte
	slots     [][]slot
	scrub     func(string) string
	remaining int
	count     int
	textSize  int
}
type slot struct {
	file       string
	start, end int64
	format     string
}

func Open(ctx context.Context, filename string, raw []byte, scrub func(string) string) (*Book, error) {
	if len(raw) > maxArchive {
		return nil, ErrUnsupported
	}
	reader, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil || len(reader.File) > maxArchiveEntries {
		return nil, ErrUnsupported
	}
	b := &Book{archive: reader, parts: make(map[string]*zip.File), reads: make(map[string][]byte), scrub: scrub, Document: &pb.OfficeDocument{}, remaining: maxTotal}
	for _, f := range reader.File {
		if !allowedEntry(f) || b.parts[f.Name] != nil {
			return nil, ErrUnsupported
		}
		b.parts[f.Name] = f
	}
	switch strings.ToLower(path.Ext(filename)) {
	case ".docx":
		err = b.word(ctx)
	case ".xlsx":
		b.Document.Spreadsheet = true
		err = b.workbook(ctx)
	default:
		return nil, ErrUnsupported
	}
	if err != nil {
		return nil, err
	}
	if b.count == 0 {
		return nil, ErrUnsupported
	}
	return b, nil
}
func allowedEntry(f *zip.File) bool {
	name := strings.ToLower(f.Name)
	if strings.Contains(name, "vbaproject") || strings.HasPrefix(name, "_xmlsignatures/") {
		return false
	}
	if strings.ContainsAny(name, "\\\x00") || strings.HasPrefix(name, "/") || path.Clean(name) != strings.TrimSuffix(name, "/") {
		return false
	}
	return f.Flags&1 == 0 && (f.FileInfo().IsDir() || f.Mode().IsRegular())
}
func (b *Book) part(name string) ([]byte, error) {
	if data, ok := b.reads[name]; ok {
		return data, nil
	}
	f := b.parts[name]
	if f == nil || f.UncompressedSize64 > maxPart || int(f.UncompressedSize64) > b.remaining {
		return nil, ErrUnsupported
	}
	input, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer func() { _ = input.Close() }()
	data, err := io.ReadAll(io.LimitReader(input, int64(min(maxPart, b.remaining))+1))
	if err != nil || uint64(len(data)) != f.UncompressedSize64 {
		return nil, ErrUnsupported
	}
	b.remaining -= len(data)
	b.reads[name] = data
	return data, nil
}
func (b *Book) display(text string) string {
	clean := b.scrub(text)
	if clean != text {
		b.Redacted = true
	}
	return clean
}
func (b *Book) section(name string) {
	b.Document.Sections = append(b.Document.Sections, &pb.DocumentSection{Name: b.display(name)})
	b.slots = append(b.slots, nil)
}
func (b *Book) add(item *pb.DocumentValue, pos slot) error {
	b.count++
	b.textSize += len(item.Text)
	if b.count > maxValues || b.textSize > maxText {
		return ErrUnsupported
	}
	idx := len(b.slots) - 1
	entry := b.Document.Sections[idx]
	item.Text = b.display(item.Text)
	entry.Values = append(entry.Values, item)
	b.slots[idx] = append(b.slots[idx], pos)
	return nil
}
