import { describe, it, expect } from "vite-plus/test";
import { formatMark, formatLines, draftLink } from "../lib/draftFormatting";
import { markRegion, pictureUri } from "../lib/imageMarkup";
import { readTable } from "../primitives/csvParser";
import { columnName, tableChange, tableStructure, printTable } from "../primitives/tableOperations";

describe("rich drafts", () => {
  it("preserves line endings and existing list markers on multiline formatting", () => {
    const text = "# Notes\r\n- first \r\n\r\nlast line\n";
    const marked = formatMark({ text, start: 0, end: text.length }, "bold");
    expect(marked.text).toBe("# **Notes**\r\n- **first** \r\n\r\n**last line**\n");
    expect(formatMark(marked, "bold").text).toBe(text);
  });
  it("keeps the selection when toggling a mark or removing an existing link", () => {
    const range = { text: "go now", start: 3, end: 6 };
    const marked = formatMark(range, "bold");
    expect(marked).toEqual({ text: "go **now**", start: 5, end: 8 });
    expect(formatMark(marked, "bold")).toEqual(range);
    const link = draftLink(range, "https://example.com/(here)");
    expect(link?.text).toBe("go [now](https://example.com/%28here%29)");
    if (!link) throw new Error("expected link");
    expect(draftLink(link, null)).toEqual(range);
    expect(draftLink(range, "https://test:pass@example.com")).toBeUndefined();
    expect(draftLink(range, "javascript:open()")).toBeUndefined();
    expect(formatLines({ text: "a\n- b\nc", start: 0, end: 6 }, "ordered").text).toBe(
      "1. a\n2. b\nc"
    );
  });
  it("normalizes reverse drags and refuses non-image payloads", () => {
    expect(markRegion({ x: 0.75, y: 0.5 }, { x: 0.25, y: 0.25 })).toMatchObject({
      x: 0.25,
      y: 0.25,
      width: 0.5,
      height: 0.25,
    });
    expect(markRegion({ x: 1, y: 0 }, { x: 1, y: 0 })).toMatchObject({
      x: 1,
      y: 0,
      width: 0,
      height: 0,
    });
    expect(() => pictureUri(new TextEncoder().encode("<svg/>"))).toThrow();
  });
});
describe("table document edits", () => {
  const fixture = '\uFEFF"Key",Value\r\n"intro","A\nB"\r\n\r\nx,10\r\n';
  const data = readTable(fixture, ",");
  const at = { row: 1, column: 1 };
  it("round trips untouched cells, quotes, empty rows, BOM and line endings", () => {
    expect(printTable(data, data.records)).toBe(fixture);
    expect(tableChange(data, at, 'X,"Y"')).toBe(fixture.replace('"A\nB"', '"X,""Y"""'));
    expect(tableChange(data, at, "X\tY\nZ\tW", true)).toBe(
      '\uFEFF"Key",Value\r\n"intro",X,Y\r\n,Z,W\r\nx,10\r\n'
    );
    expect(columnName(26)).toBe("AA");
  });
  it("edits distant cells sparsely and refuses a paste that would expand past the field budget", () => {
    const text = "left,right\n" + ",".repeat(4999) + "tail\nshort";
    const wide = readTable(text, ",");
    const distant = { row: 1, column: 4999 };
    expect(tableStructure(wide, distant, "duplicateColumn")).toBe(
      text.replace("tail", "tail,tail")
    );
    expect(tableChange(wide, distant, "edited")).toBe(text.replace("tail", "edited"));
    expect(tableChange(wide, distant, "x\ty\n".repeat(50), true)).toBeUndefined();
    expect(tableChange(wide, distant, "x\ty", true)).toBe(text.replace("tail", "x,y"));
    expect(readTable(",".repeat(16384), ",").valid).toBe(false);
  });
  it("changes rows and columns without losing the header", () => {
    const tsv = readTable("A\tB\nkey\t13\nfoo\t2", "\t");
    expect(tableStructure(tsv, at, "sortUp")).toBe("A\tB\nfoo\t2\nkey\t13");
    expect(tableStructure(tsv, at, "duplicateColumn")).toBe("A\tB\tB\nkey\t13\t13\nfoo\t2\t2");
    expect(tableStructure(tsv, at, "deleteRow")).toBe("A\tB\nfoo\t2");
    expect(tableStructure(tsv, at, "addRow")).toBe("A\tB\nkey\t13\n\t\nfoo\t2");
    expect(tableChange(readTable('a,b\nx,"open', ","), at, "y")).toBeUndefined();
    expect(tableChange(data, at, "x\t".repeat(257), true)).toBeUndefined();
  });
});
