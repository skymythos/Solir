package office

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const (
	maxEditBytes        = 65536
	firstPrintableASCII = 32
)

type replacement struct {
	slot
	data []byte
}

func (s slot) fits(size int) bool {
	return s.start >= 0 && s.end >= s.start && s.end <= int64(size)
}

func (b *Book) Edit(ctx context.Context, edits []*pb.DocumentEdit) ([]byte, error) {
	if b.Redacted || len(edits) == 0 || len(edits) > maxValues {
		return nil, ErrInvalidEdit
	}
	changes := map[string][]replacement{}
	total := 0
	for _, edit := range edits {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		patch, err := b.replacement(edit)
		if err != nil {
			return nil, err
		}
		total += len(patch.data)
		if total > maxText {
			return nil, ErrInvalidEdit
		}
		changes[patch.file] = append(changes[patch.file], patch)
	}
	return b.encode(ctx, changes)
}

func (b *Book) encode(ctx context.Context, changes map[string][]replacement) ([]byte, error) {
	var out bytes.Buffer
	writer := zip.NewWriter(&out)
	for _, f := range b.archive.File {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if err := b.writePart(writer, f, changes[f.Name]); err != nil {
			return nil, err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	if out.Len() > maxArchive {
		return nil, ErrInvalidEdit
	}
	return out.Bytes(), nil
}
func (b *Book) writePart(writer *zip.Writer, file *zip.File, changes []replacement) error {
	if len(changes) == 0 {
		return writer.Copy(file)
	}
	slices.SortFunc(changes, func(a, c replacement) int { return int(a.start - c.start) })
	raw := b.reads[file.Name]
	if raw == nil {
		return ErrInvalidEdit
	}
	var content bytes.Buffer
	var cursor int64
	last := int64(-1)
	for _, change := range changes {
		if change.start < cursor || last == change.start || !change.fits(len(raw)) {
			return ErrInvalidEdit
		}
		content.Write(raw[cursor:change.start])
		content.Write(change.data)
		cursor = change.end
		last = change.start
	}
	content.Write(raw[cursor:])
	if content.Len() > maxPart {
		return ErrInvalidEdit
	}
	header := file.FileHeader
	w, err := writer.CreateHeader(&header)
	if err != nil {
		return err
	}
	_, err = w.Write(content.Bytes())
	return err
}
func (b *Book) replacement(edit *pb.DocumentEdit) (replacement, error) {
	section, index := int(edit.GetSection()), int(edit.GetIndex())
	if edit == nil || section < 0 || section >= len(b.slots) || index < 0 || index >= len(b.slots[section]) {
		return replacement{}, ErrInvalidEdit
	}
	item := b.Document.Sections[section].Values[index]
	text := edit.GetText()
	if item.Locked || !b.editableText(text) {
		return replacement{}, ErrInvalidEdit
	}
	dest := b.slots[section][index]
	var out bytes.Buffer
	if err := xml.EscapeText(&out, []byte(text)); err != nil {
		return replacement{}, err
	}
	if !b.Document.Spreadsheet {
		return replacement{dest, out.Bytes()}, nil
	}
	raw := b.reads[dest.file]
	if raw == nil || !dest.fits(len(raw)) {
		return replacement{}, ErrInvalidEdit
	}
	data, err := renderCell(raw[dest.start:dest.end], out.String(), item.Style == "number")
	return replacement{dest, data}, err
}

func (b *Book) editableText(text string) bool {
	return len(text) <= maxEditBytes && utf8.ValidString(text) && !strings.ContainsFunc(text, invalidCharacter) && b.scrub(text) == text
}

func invalidCharacter(r rune) bool {
	return r != '\n' && r != '\t' && r != '\r' && r < firstPrintableASCII || r == '\uffff' || r == '\ufffe'
}

var cellTag = regexp.MustCompile(`^<([a-zA-Z0-9_]+:)?c(?:\s|/|>)`)
var cellType = regexp.MustCompile(`\s+t\s*=\s*(?:"(?:s|str|inlineStr)"|'(?:s|str|inlineStr)')`)

func renderCell(raw []byte, escaped string, numeric bool) ([]byte, error) {
	match := cellTag.FindSubmatch(raw)
	end := bytes.IndexByte(raw, '>')
	if len(match) != 2 || end < 0 {
		return nil, ErrInvalidEdit
	}
	prefix := string(match[1])
	start := strings.TrimSuffix(string(raw[:end]), "/")
	closeTag := "</" + prefix + "c>"
	if numeric {
		if escaped == "" {
			return []byte(start + ">" + closeTag), nil
		}
		if !validNumber(escaped) {
			return nil, ErrInvalidEdit
		}
		return []byte(start + "><" + prefix + "v>" + escaped + "</" + prefix + "v>" + closeTag), nil
	}
	if !cellType.MatchString(start) {
		return nil, ErrInvalidEdit
	}
	start = cellType.ReplaceAllString(start, ` t="inlineStr"`)
	return []byte(start + "><" + prefix + "is><" + prefix + "t xml:space=\"preserve\">" + escaped + "</" + prefix + "t></" + prefix + "is>" + closeTag), nil
}

var numberPattern = regexp.MustCompile(`^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$`)

func validNumber(text string) bool {
	if !numberPattern.MatchString(text) {
		return false
	}
	n, err := strconv.ParseFloat(text, 64)
	return err == nil && !math.IsNaN(n) && !math.IsInf(n, 0)
}
