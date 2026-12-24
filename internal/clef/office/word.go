package office

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"strings"

	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const wordFile = "word/document.xml"

func attribute(start xml.StartElement, name string) string {
	for _, a := range start.Attr {
		if a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

type paragraph struct {
	row, column  int32
	style        string
	bold, italic bool
	active       bool
}

func (p *paragraph) start(el xml.StartElement) {
	switch el.Name.Local {
	case "p":
		*p = paragraph{row: p.row + 1, active: true}
	case "pStyle":
		p.style = attribute(el, "val")
	case "r":
		p.bold = false
		p.italic = false
	case "b":
		p.bold = attribute(el, "val") != "0"
	case "i":
		p.italic = attribute(el, "val") != "0"
	}
}

func (p *paragraph) appearance() string {
	styles := []string{}
	switch strings.ToLower(p.style) {
	case "title", "heading1", "heading2", "heading3", "subtitle":
		styles = append(styles, strings.ToLower(p.style))
	}
	if p.bold {
		styles = append(styles, "bold")
	}
	if p.italic {
		styles = append(styles, "italic")
	}
	return strings.Join(styles, " ")
}

func (b *Book) word(ctx context.Context) error {
	raw, err := b.part(wordFile)
	if err != nil {
		return err
	}
	b.section("")
	p := &paragraph{row: -1}
	decoder := xml.NewDecoder(bytes.NewReader(raw))
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return ErrUnsupported
		}
		if err = ctx.Err(); err != nil {
			return err
		}
		if end, ok := token.(xml.EndElement); ok && end.Name.Local == "p" {
			p.active = false
		}
		start, ok := token.(xml.StartElement)
		if !ok {
			continue
		}
		p.start(start)
		if start.Name.Local != "t" || !p.active {
			continue
		}
		if err = b.readRun(decoder, raw, p, start); err != nil {
			return err
		}
	}
}
func (b *Book) readRun(decoder *xml.Decoder, raw []byte, p *paragraph, start xml.StartElement) error {
	first := decoder.InputOffset()
	var text string
	if err := decoder.DecodeElement(&text, &start); err != nil {
		return ErrUnsupported
	}
	if first == decoder.InputOffset() {
		return nil
	}
	end := bytes.LastIndex(raw[first:decoder.InputOffset()], []byte("</"))
	if end < 0 {
		return ErrUnsupported
	}
	value := &pb.DocumentValue{Text: text, Row: p.row, Column: p.column, Style: p.appearance()}
	p.column++
	return b.add(value, slot{file: wordFile, start: first, end: first + int64(end), format: "word"})
}
