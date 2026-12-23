import type { ChangeSet } from "@codemirror/state";

export function editorText(value: string) {
  return value.replace(/\r\n?/g, "\n");
}

function originalOffsets(previous: string) {
  const contents = previous.matchAll(/\r\n/g);
  let next = contents.next();
  let extra = 0;
  return (offset: number) => {
    while (!next.done && next.value.index < offset + extra) {
      extra++;
      next = contents.next();
    }
    return offset + extra;
  };
}

export function editorSource(previous: string, value: string, changes?: ChangeSet) {
  if (!previous.includes("\r")) return value;
  const ending = /\r\n?|\n/.exec(previous)?.[0] ?? "\n";
  if (!changes || !/[\r\n]/.test(previous.replaceAll(ending, "")))
    return value.replaceAll("\n", ending);
  const original = originalOffsets(previous);
  const parts: string[] = [];
  let cursor = 0;
  changes.iterChanges((from, to, start, end) => {
    parts.push(
      previous.slice(cursor, original(from)),
      value.slice(start, end).replaceAll("\n", ending)
    );
    cursor = original(to);
  });
  parts.push(previous.slice(cursor));
  const text = parts.join("");
  if (editorText(text) === value) return text;
  return value.replaceAll("\n", ending);
}
