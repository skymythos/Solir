import { useId, useState, type KeyboardEvent } from "react";
import type { NavigationQuery, NavigationTrail } from "@solir/stave";
import type { CodeLocation } from "@solir/protocol";
import type { MessageKey } from "../../i18n";
import { moveFocus } from "./LocationChoices";

const filterGroupCount = 2;

const pageSize = 100;
const kinds = [
  { id: "all", label: "codeNav.all" },
  { id: "read", label: "codeNav.read" },
  { id: "write", label: "codeNav.write" },
  { id: "call", label: "codeNav.call" },
  { id: "declaration", label: "codeNav.declaration" },
] satisfies readonly { id: string; label: MessageKey }[];

function contains(
  location: Pick<CodeLocation, "path" | "line" | "character" | "endLine" | "endCharacter">,
  origin: NavigationQuery["origin"]
) {
  if (location.path !== origin.path) return false;
  const { line, character } = origin;
  if (line < location.line || line > location.endLine) return false;
  if (line === location.line && character < location.character) return false;
  return line !== location.endLine || character < location.endCharacter;
}

export function initialChoice(query: NavigationQuery, trail?: NavigationTrail) {
  const locations = query.reply?.locations ?? [];
  if (!locations.length) return -1;
  const selected = locations.findIndex((l) => contains(l, query.origin));
  const reference = trail?.reference;
  if (query.action === "references" && reference && contains(reference.current, query.origin)) {
    const next = reference.next;
    const index = locations.findIndex(
      (l) => l.path === next.path && l.line === next.line && l.character === next.character
    );
    if (index >= 0) return index;
  }
  return (selected + 1) % locations.length;
}

function switchTab(
  event: KeyboardEvent<HTMLDivElement>,
  index: number,
  groups: typeof kinds,
  select: (key: string) => void
) {
  const prev = event.key === "ArrowLeft" || event.shiftKey;
  const next = (index + 1 - Number(prev) * 2 + groups.length) % groups.length;
  const tab = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next];
  event.preventDefault();
  event.stopPropagation();
  select(groups[next]?.id ?? "all");
  tab?.focus();
  tab?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

function modified(event: KeyboardEvent) {
  return (
    event.defaultPrevented ||
    event.metaKey ||
    event.altKey ||
    event.ctrlKey ||
    event.nativeEvent.isComposing
  );
}

export function useLocationResults(query: NavigationQuery, trail?: NavigationTrail) {
  const [filter, set] = useState("all");
  const [above, earlier] = useState(0);
  const [below, later] = useState(0);
  const panel = useId();
  const initial = initialChoice(query, trail);
  const locations = query.reply?.locations ?? [];
  const groups = kinds.filter((k) => k.id === "all" || locations.some((l) => l.usage === k.id));
  const rows = locations.map((location, index) => ({ location, index }));
  const options = rows.filter((row) => filter === "all" || row.location.usage === filter);
  const current = Math.max(
    0,
    Math.floor(options.findIndex((row) => row.index === initial) / pageSize)
  );
  const start = Math.max(0, current - above) * pageSize;
  const end = (current + below + 1) * pageSize;
  const filters = query.action === "references" && groups.length > filterGroupCount;
  function select(key: string) {
    set(key);
    earlier(0);
    later(0);
  }
  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    if (modified(event)) return;
    const onTab = event.target instanceof Element && event.target.getAttribute("role") === "tab";
    const horizontal = onTab && (event.key === "ArrowLeft" || event.key === "ArrowRight");
    if (!filters || (!horizontal && event.key !== "Tab")) return moveFocus(event);
    switchTab(
      event,
      groups.findIndex((k) => k.id === filter),
      groups,
      select
    );
  }
  return {
    panel,
    initial,
    rows,
    options,
    groups,
    filters,
    filter,
    select,
    start,
    end,
    earlier,
    later,
    keydown,
  };
}
