import type { KeyboardEvent } from "react";
import type { CodeLocation } from "@solir/protocol";
import { useI18n } from "../../i18n";

function LinePreview({ location }: { location: CodeLocation }) {
  const { t } = useI18n();
  const { preview, character, endCharacter, previewStartCharacter } = location;
  if (!preview) return t("codeNav.noPreview");
  const start = character - previewStartCharacter;
  const end = endCharacter - previewStartCharacter;
  if (location.line !== location.endLine || start < 0 || end <= start || start >= preview.length)
    return <span className="truncate">{preview}</span>;
  return (
    <>
      <span className="min-w-0 overflow-hidden text-ellipsis">{preview.slice(0, start)}</span>
      <mark className="shrink-0 rounded-xs bg-amber-300/45 text-foreground dark:bg-amber-400/30">
        {preview.slice(start, end)}
      </mark>
      <span className="min-w-0 overflow-hidden text-ellipsis">{preview.slice(end)}</span>
    </>
  );
}

export type Row = { location: CodeLocation; index: number };

function basename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

function labelsFor(rows: readonly Row[]) {
  const names = new Map<string, string>();
  for (const { location } of rows) {
    const name = basename(location.path);
    const seen = names.get(name) ?? location.path;
    if (seen === location.path) names.set(name, location.path);
    else names.set(name, "");
  }
  return (path: string) => {
    const name = basename(path);
    if (names.get(name)) return name;
    return path;
  };
}

export function Choices({
  rows,
  all = rows,
  initial,
  choose,
}: {
  rows: readonly Row[];
  all?: readonly Row[];
  initial?: number;
  choose: (index: number) => void;
}) {
  const { t } = useI18n();
  const display = labelsFor(all);
  return (
    <>
      {rows.map(({ location, index }) => {
        const { path } = location;
        const line = location.line + 1;
        const label = t("codeNav.open", { path, line, column: location.character + 1 });
        return (
          <button
            type="button"
            data-location-result={index}
            data-initial-location-result={index === initial}
            key={index}
            aria-label={label}
            title={label}
            onClick={() => choose(index)}
            className="flex min-w-0 shrink-0 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-accent focus:bg-accent focus:outline-none"
          >
            <span
              dir="ltr"
              className="flex min-w-0 flex-1 overflow-hidden font-mono text-sm whitespace-pre select-text"
            >
              <LinePreview location={location} />
            </span>
            <span dir="ltr" className="flex max-w-1/3 shrink-0 text-sm text-muted-foreground">
              <span className="truncate" title={path}>
                {display(path)}
              </span>
              <span className="shrink-0 tabular-nums">:{line}</span>
            </span>
          </button>
        );
      })}
    </>
  );
}

export function focusResult(node: HTMLDivElement | null) {
  if (!node) return;
  const button =
    node.querySelector<HTMLButtonElement>('[data-initial-location-result="true"]') ??
    node.querySelector<HTMLButtonElement>("[data-location-result]");
  button?.focus();
}

export function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const choices = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      "button:not([role=tab]):not([disabled])"
    ),
  ];
  if (!choices.length) return;
  event.preventDefault();
  const current = choices.findIndex((el) => el === document.activeElement);
  const index =
    { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: choices.length - 1 }[event.key] ??
    0;
  choices[Math.max(0, Math.min(index, choices.length - 1))]?.focus();
}
