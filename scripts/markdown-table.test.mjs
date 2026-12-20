import assert from "node:assert/strict";
import test from "node:test";
import { parseTableBlock } from "../packages/ui-react/src/lib/markdownTable.ts";

test("packages/ui-react/src/lib/markdownTable.ts preserves double-backtick pipes", () => {
  const lines = ["| ``a|b`` | Value |", "| --- | --- |", "| ``c|d`` | tail |"];
  assert.deepEqual(parseTableBlock(lines, 0), {
    headers: ["``a|b``", "Value"],
    alignments: ["left", "left"],
    rows: [["``c|d``", "tail"]],
    next: 3,
  });
});

test("packages/ui-react/src/lib/markdownTable.ts preserves shorter embedded backticks", () => {
  const lines = ["| Code | Value |", "| --- | --- |", "| ``a`b|c`` | tail |"];
  assert.deepEqual(parseTableBlock(lines, 0), {
    headers: ["Code", "Value"],
    alignments: ["left", "left"],
    rows: [["``a`b|c``", "tail"]],
    next: 3,
  });
});

test("packages/ui-react/src/lib/markdownTable.ts splits unclosed backtick rows", () => {
  const lines = [
    "| Code | Middle | Last |",
    "| --- | --- | --- |",
    "| `open | middle | tail |",
    "| ``open | middle | tail |",
  ];
  assert.deepEqual(parseTableBlock(lines, 0), {
    headers: ["Code", "Middle", "Last"],
    alignments: ["left", "left", "left"],
    rows: [
      ["`open", "middle", "tail"],
      ["``open", "middle", "tail"],
    ],
    next: 4,
  });
});

test("packages/ui-react/src/lib/markdownTable.ts preserves code and escaped pipes", () => {
  const lines = ["| Code | Escaped | Last |", "| --- | --- | --- |", "| `a|b` | c\\|d | tail |"];
  assert.deepEqual(parseTableBlock(lines, 0), {
    headers: ["Code", "Escaped", "Last"],
    alignments: ["left", "left", "left"],
    rows: [["`a|b`", "c|d", "tail"]],
    next: 3,
  });
});

test("packages/ui-react/src/lib/markdownTable.ts resolves column alignments", () => {
  const lines = [
    "Before the table",
    "| Left | Center | Right | Default |",
    "| :--- | :---: | ---: | --- |",
    "| a | b | c | d |",
    "After the table",
  ];
  assert.deepEqual(parseTableBlock(lines, 1), {
    headers: ["Left", "Center", "Right", "Default"],
    alignments: ["left", "center", "right", "left"],
    rows: [["a", "b", "c", "d"]],
    next: 4,
  });
});
