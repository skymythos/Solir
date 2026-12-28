package office

import (
	"archive/zip"
	"bytes"
	"errors"
	"strings"
	"testing"

	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func fixture(t *testing.T, parts map[string]string) []byte {
	t.Helper()
	var out bytes.Buffer
	archive := zip.NewWriter(&out)
	for name, data := range parts {
		entry, err := archive.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = entry.Write([]byte(data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
func scrub(s string) string { return strings.ReplaceAll(s, "private-value", "[hidden]") }

func TestWordEdits(t *testing.T) {
	original := `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Old text</w:t></w:r><w:r><w:t> second</w:t></w:r></w:p><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>`
	parts := map[string]string{wordFile: original, "word/media/one.png": "untouched"}
	raw := fixture(t, parts)
	book, err := Open(t.Context(), "report.docx", raw, scrub)
	if err != nil {
		t.Fatal(err)
	}
	values := book.Document.Sections[0].Values
	if len(values) != 3 || values[0].Style != "heading1 bold" || values[1].Column != 1 || values[2].Row != 1 {
		t.Fatal(values)
	}
	result, err := book.Edit(t.Context(), []*pb.DocumentEdit{{Index: 2, Text: "Notes"}, {Text: "A < B & C"}})
	if err != nil {
		t.Fatal(err)
	}
	next, err := Open(t.Context(), "report.docx", result, scrub)
	if err != nil {
		t.Fatal(err)
	}
	expected := strings.NewReplacer("Old text", "A &lt; B &amp; C", "Body", "Notes").Replace(original)
	if string(next.reads[wordFile]) != expected {
		t.Fatalf("unexpected XML %q", next.reads[wordFile])
	}
	embedded, err := next.part("word/media/one.png")
	if err != nil || string(embedded) != "untouched" {
		t.Fatal("embedded resource changed", err)
	}
	parts[wordFile] = strings.ReplaceAll(original, "Old text", "private-value")
	locked, err := Open(t.Context(), "note.docx", fixture(t, parts), scrub)
	if err != nil || !locked.Redacted {
		t.Fatal(err)
	}
	if _, err = locked.Edit(t.Context(), []*pb.DocumentEdit{{Text: "x"}}); !errors.Is(err, ErrInvalidEdit) {
		t.Fatal(err)
	}
	checkIncompleteEditSource(t, book, wordFile)
}

func TestSpreadsheetEdits(t *testing.T) {
	const file = "xl/worksheets/sheet1.xml"
	parts := map[string]string{
		"xl/workbook.xml":            `<workbook xmlns:r="rel"><sheets><sheet name="Budget" r:id="rId1"/></sheets></workbook>`,
		"xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
		"xl/sharedStrings.xml":       `<sst><si><t>Label</t></si></sst>`,
		file:                         `<worksheet><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>0</v></c><c r="D2" s="2"><v>12</v></c><c r="AB2"><f>D2*2</f><v>24</v></c></row></sheetData></worksheet>`,
	}
	raw := fixture(t, parts)
	book, err := Open(t.Context(), "book.xlsx", raw, scrub)
	if err != nil {
		t.Fatal(err)
	}
	values := book.Document.Sections[0].Values
	if book.Document.Sections[0].Name != "Budget" || values[0].Text != "Label" || values[3].Column != 27 || !values[3].Locked {
		t.Fatal(book.Document)
	}
	data, err := book.Edit(t.Context(), []*pb.DocumentEdit{{Index: 2, Text: "-10.5"}, {Index: 0, Text: "=2 < 3"}})
	if err != nil {
		t.Fatal(err)
	}
	saved, err := Open(t.Context(), "book.xlsx", data, scrub)
	if err != nil {
		t.Fatal(err)
	}
	updated := saved.Document.Sections[0].Values
	if updated[0].Text != "=2 < 3" || updated[1].Text != "Label" || updated[2].Text != "-10.5" || updated[3].Text != "=D2*2" {
		t.Fatal(updated)
	}
	if !strings.Contains(string(saved.reads[file]), `<c r="D2" s="2"><v>-10.5</v>`) {
		t.Fatal("number style lost")
	}
	for _, patch := range [][]*pb.DocumentEdit{{{Index: 3, Text: "0"}}, {{Section: 1}}, {{Index: 0}, {Index: 0}}, {{Index: 2, Text: "NaN"}}, {{Index: 2, Text: "=sum(1)"}}, {{Index: 1, Text: "private-value"}}} {
		if _, err = book.Edit(t.Context(), patch); !errors.Is(err, ErrInvalidEdit) {
			t.Fatal(patch, err)
		}
	}
	checkIncompleteEditSource(t, book, file)
}

func TestRejectUnsafeDocument(t *testing.T) {
	for _, input := range []map[string]string{{wordFile: "<bad>"}, {wordFile: "<!DOCTYPE x><x/>", "../target": "x"}, {"word/vbaProject.bin": "payload"}, {wordFile: strings.Repeat("a", maxPart+1)}} {
		if _, err := Open(t.Context(), "note.docx", fixture(t, input), scrub); err == nil {
			t.Fatal("malformed input accepted")
		}
	}
}

func checkIncompleteEditSource(t *testing.T, book *Book, file string) {
	t.Helper()
	for _, part := range [][]byte{nil, []byte("<")} {
		book.reads[file] = part
		result, err := book.Edit(t.Context(), []*pb.DocumentEdit{{Text: "updated"}})
		if !errors.Is(err, ErrInvalidEdit) || len(result) != 0 {
			t.Fatalf("incomplete source produced %d bytes with error %v", len(result), err)
		}
	}
}
