package office

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"path"
	"strconv"
	"strings"

	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const (
	maxSheets             = 64
	maxSpreadsheetColumns = 16384
	maxSpreadsheetRows    = 1048576
)

type sheetName struct {
	Name string `xml:"name,attr"`
	ID   string `xml:"id,attr"`
}
type relation struct {
	ID     string `xml:"Id,attr"`
	Target string `xml:"Target,attr"`
	Mode   string `xml:"TargetMode,attr"`
}
type valueText struct {
	Text string   `xml:"t"`
	Runs []string `xml:"r>t"`
}

func (v valueText) plain() string { return v.Text + strings.Join(v.Runs, "") }
func (b *Book) xmlFile(name string, out any) error {
	data, err := b.part(name)
	if err != nil {
		return err
	}
	if err = xml.Unmarshal(data, out); err != nil {
		return ErrUnsupported
	}
	return nil
}
func (b *Book) workbook(ctx context.Context) error {
	var book struct {
		Sheets []sheetName `xml:"sheets>sheet"`
	}
	var rels struct {
		Items []relation `xml:"Relationship"`
	}
	if err := b.xmlFile("xl/workbook.xml", &book); err != nil {
		return err
	}
	if err := b.xmlFile("xl/_rels/workbook.xml.rels", &rels); err != nil {
		return err
	}
	if len(book.Sheets) > maxSheets {
		return ErrUnsupported
	}
	names := worksheetPaths(rels.Items)
	shared, err := b.readStrings(ctx)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	for _, sheet := range book.Sheets {
		file := names[sheet.ID]
		if file == "" || seen[file] {
			return ErrUnsupported
		}
		seen[file] = true
		b.section(sheet.Name)
		if err = b.readSheet(ctx, file, shared); err != nil {
			return err
		}
	}
	return nil
}

func worksheetPaths(items []relation) map[string]string {
	names := map[string]string{}
	for _, r := range items {
		target := path.Join("/xl", r.Target)
		if strings.HasPrefix(r.Target, "/") {
			target = path.Clean(r.Target)
		}
		if strings.HasPrefix(target, "/xl/worksheets/") && r.Mode != "External" {
			names[r.ID] = strings.TrimPrefix(target, "/")
		}
	}
	return names
}

func (b *Book) readStrings(ctx context.Context) ([]string, error) {
	const file = "xl/sharedStrings.xml"
	if b.parts[file] == nil {
		return nil, nil
	}
	data, err := b.part(file)
	if err != nil {
		return nil, err
	}
	decoder := xml.NewDecoder(bytes.NewReader(data))
	var list []string
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return list, nil
		}
		if err != nil || len(list) > maxValues {
			return nil, ErrUnsupported
		}
		if err = ctx.Err(); err != nil {
			return nil, err
		}
		start, ok := token.(xml.StartElement)
		if !ok || start.Name.Local != "si" {
			continue
		}
		var item valueText
		if err = decoder.DecodeElement(&item, &start); err != nil {
			return nil, ErrUnsupported
		}
		list = append(list, item.plain())
	}
}
func (b *Book) readSheet(ctx context.Context, file string, shared []string) error {
	data, err := b.part(file)
	if err != nil {
		return err
	}
	decoder := xml.NewDecoder(bytes.NewReader(data))
	seen := map[string]bool{}
	for {
		offset := decoder.InputOffset()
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
		start, ok := token.(xml.StartElement)
		if !ok || start.Name.Local != "c" {
			continue
		}
		address := attribute(start, "r")
		if seen[address] {
			return ErrUnsupported
		}
		seen[address] = true
		var cell xlsxCell
		if err = decoder.DecodeElement(&cell, &start); err != nil {
			return ErrUnsupported
		}
		value, err := cell.read(address, shared)
		if err != nil {
			return err
		}
		pos := slot{file: file, start: offset, end: decoder.InputOffset(), format: cell.Kind}
		if err = b.add(value, pos); err != nil {
			return err
		}
	}
}

type xlsxCell struct {
	Kind    string    `xml:"t,attr"`
	Value   string    `xml:"v"`
	Formula *string   `xml:"f"`
	Inline  valueText `xml:"is"`
}

func (c xlsxCell) read(address string, shared []string) (*pb.DocumentValue, error) {
	v, err := coordinates(address)
	if err != nil {
		return nil, err
	}
	v.Text = c.Value
	if c.Formula != nil {
		v.Style = "formula"
		v.Locked = true
		if *c.Formula != "" {
			v.Text = "=" + *c.Formula
		}
		return v, nil
	}
	switch c.Kind {
	case "s":
		idx, err := strconv.Atoi(c.Value)
		if err != nil || idx < 0 || idx >= len(shared) {
			return nil, ErrUnsupported
		}
		v.Text = shared[idx]
	case "inlineStr":
		v.Text = c.Inline.plain()
		v.Locked = len(c.Inline.Runs) > 0
	case "", "n":
		v.Style = "number"
	case "str":
	default:
		v.Locked = true
	}
	return v, nil
}
func coordinates(address string) (*pb.DocumentValue, error) {
	index := 0
	var col int32
	for index < len(address) && address[index] >= 'A' && address[index] <= 'Z' {
		col = col*26 + int32(address[index]-'A') + 1
		if col > maxSpreadsheetColumns {
			return nil, ErrUnsupported
		}
		index++
	}
	row, err := strconv.ParseInt(address[index:], 10, 32)
	if err != nil || row < 1 || row > maxSpreadsheetRows || col == 0 {
		return nil, ErrUnsupported
	}
	return &pb.DocumentValue{Row: int32(row) - 1, Column: col - 1}, nil
}
