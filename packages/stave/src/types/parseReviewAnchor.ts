import { reviewLimits } from "./toolOptions";
import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "./values";

function positive(raw: unknown): raw is number {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0;
}

function lineRange(lineStart: unknown, lineNumber: unknown) {
  if (lineNumber == null && lineStart === undefined) return { lineNumber: null };
  if (!positive(lineNumber)) return;
  if (lineStart === undefined) return { lineNumber };
  if (
    !positive(lineStart) ||
    lineStart > lineNumber ||
    lineNumber - lineStart >= reviewLimits.rangeLines
  )
    return;
  return { lineNumber, lineStart };
}

function parseSide(side: unknown): "old" | "new" | undefined | false {
  if (side === "old" || side === "new" || side === undefined) return side;
  return false;
}

function identity(raw: Record<string, unknown>) {
  if (typeof raw.filePath !== "string") return;
  if (raw.noteId !== undefined && typeof raw.noteId !== "string") return;
  const filePath = parseNonEmptyTrimmed(raw.filePath);
  const noteId = parseOptionalNonEmptyTrimmed(raw.noteId);
  if (raw.noteId !== undefined && !noteId) return;
  if (filePath) return { filePath, noteId };
}

export function parseReviewAnchor(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const raw = value as Record<string, unknown>;
  const range = lineRange(raw.lineStart, raw.lineNumber);
  const side = parseSide(raw.side);
  const id = identity(raw);
  if (!id || !range || side === false || typeof raw.lineText !== "string") return;
  return { ...range, ...id, side, lineText: raw.lineText };
}
