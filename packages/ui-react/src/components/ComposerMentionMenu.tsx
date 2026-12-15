import { AtSign, Check, FileCode2, Sparkles, X } from "lucide-react";
import type { SkillInfo, WorkspaceFileNode } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useSlice } from "../primitives/StaveContext";
import { cn } from "../lib/utils";

export type MentionTrigger = "@" | "$";

export interface TrailingMention {
  readonly trigger: MentionTrigger;
  readonly query: string;
}

export type MentionItem =
  | { readonly kind: "file"; readonly path: string; readonly name: string }
  | { readonly kind: "skill"; readonly item: SkillInfo };

const MAX_MENTION_RESULTS = 12;

export function extractTrailingMention(draft: string): TrailingMention | null {
  const match = /(?:^|\s)([@$])([^\s]*)$/.exec(draft);
  if (!match) return null;
  const trigger = match[1];
  if (trigger !== "@" && trigger !== "$") return null;
  return { trigger, query: match[2] ?? "" };
}

export function replaceTrailingMention(draft: string, replacement: string): string {
  return draft.replace(/(^|\s)[@$][^\s]*$/, `$1${replacement}`);
}

function scoreFileMatch(file: WorkspaceFileNode, query: string): number {
  if (!query) return 1;
  const nameLower = file.name.toLowerCase();
  const pathLower = file.path.toLowerCase();
  if (nameLower === query) return 100;
  if (nameLower.startsWith(query)) return 80;
  if (nameLower.includes(query)) return 60;
  if (pathLower.includes(query)) return 40;
  let qi = 0;
  for (let i = 0; i < pathLower.length && qi < query.length; i += 1) {
    if (pathLower[i] === query[qi]) qi += 1;
  }
  if (qi === query.length) return 20;
  return 0;
}

function filterFileEntries(files: readonly WorkspaceFileNode[], q: string): MentionItem[] {
  const scored: Array<{ readonly file: WorkspaceFileNode; readonly score: number }> = [];
  for (const file of files) {
    if (file.kind !== "file") continue;
    const score = scoreFileMatch(file, q);
    if (score > 0) scored.push({ file, score });
  }
  return scored
    .toSorted((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path))
    .slice(0, MAX_MENTION_RESULTS)
    .map(({ file }) => ({ kind: "file", path: file.path, name: file.name }));
}

export function filterMentionItems(
  mention: TrailingMention | null,
  files: readonly WorkspaceFileNode[],
  skills: readonly SkillInfo[]
): MentionItem[] {
  if (!mention) return [];
  const q = mention.query.trim().toLowerCase();
  if (mention.trigger === "@") {
    return filterFileEntries(files, q);
  }
  return skills
    .filter((s) => s.enabled)
    .filter((s) => !q || s.name.toLowerCase().includes(q) || s.desc.toLowerCase().includes(q))
    .slice(0, MAX_MENTION_RESULTS)
    .map((item) => ({ kind: "skill", item }));
}

export function handleMentionNavKey(args: {
  readonly key: string;
  readonly items: readonly MentionItem[];
  readonly selectedIndex: number;
  readonly setSelectedIndex: (n: number) => void;
  readonly onPick: (entry: MentionItem) => void;
  readonly onDismiss: () => void;
}): boolean {
  const { key, items, selectedIndex, setSelectedIndex, onPick, onDismiss } = args;
  if (key === "Escape") {
    onDismiss();
    return true;
  }
  if (items.length === 0) return false;
  if (key === "ArrowDown") {
    setSelectedIndex((selectedIndex + 1) % items.length);
    return true;
  }
  if (key === "ArrowUp") {
    setSelectedIndex((selectedIndex - 1 + items.length) % items.length);
    return true;
  }
  if (key === "Enter" || key === "Tab") {
    const picked = items[Math.min(Math.max(selectedIndex, 0), items.length - 1)];
    if (picked) onPick(picked);
    return true;
  }
  return false;
}

function mentionRowClass(selected: boolean): string {
  if (selected) return "bg-accent text-foreground";
  return "hover:bg-secondary/80 text-foreground";
}

function MentionRow({
  entry,
  selected,
  mountedSkills,
  onSelect,
}: {
  readonly entry: MentionItem;
  readonly selected: boolean;
  readonly mountedSkills: readonly string[];
  readonly onSelect: () => void;
}) {
  if (entry.kind === "file") {
    return (
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors",
          mentionRowClass(selected)
        )}
      >
        <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium">{entry.name}</div>
          <div className="truncate font-mono text-[10.5px] text-muted-foreground">{entry.path}</div>
        </div>
      </button>
    );
  }
  const mounted = mountedSkills.includes(entry.item.name);
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors",
        mentionRowClass(selected)
      )}
    >
      <Sparkles className="size-3.5 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium">{entry.item.name}</div>
        {Boolean(entry.item.desc) && (
          <div className="truncate text-[11px] text-muted-foreground">{entry.item.desc}</div>
        )}
      </div>
      {mounted && <Check className="size-3.5 shrink-0 text-[var(--ok)]" />}
    </button>
  );
}

export function ComposerMentionMenu({
  mention,
  items,
  selectedIndex,
  onSelect,
  onDismiss,
}: {
  readonly mention: TrailingMention;
  readonly items: readonly MentionItem[];
  readonly selectedIndex: number;
  readonly onSelect: (entry: MentionItem) => void;
  readonly onDismiss: () => void;
}) {
  const { t } = useI18n();
  const mountedSkills = useSlice((s) => s.composerMountedSkills);
  const isFile = mention.trigger === "@";
  let title = t("composer.mentionSkillTitle");
  let emptyText = t("composer.mentionSkillEmpty");
  if (isFile) {
    title = t("composer.mentionFileTitle");
    emptyText = t("composer.mentionFileEmpty");
  }

  return (
    <div
      data-testid="solir-composer-mention-menu"
      data-mention-trigger={mention.trigger}
      className="mb-2 w-full max-w-lg rounded-2xl border border-border bg-card/95 shadow-lg backdrop-blur-md"
    >
      <div className="flex items-center justify-between border-b border-border/80 px-3 py-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-foreground">
          {isFile && <AtSign className="size-3.5 text-primary" />}
          {!isFile && <Sparkles className="size-3.5 text-primary" />}
          <span>{title}</span>
          {Boolean(mention.query) && (
            <span className="rounded-full bg-secondary px-2 py-0.5 font-mono text-[10.5px] font-normal text-muted-foreground">
              {`${mention.trigger}${mention.query}`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[10.5px] text-muted-foreground">
          <span className="font-mono">{t("composer.slashHint")}</span>
          <button
            type="button"
            onClick={onDismiss}
            className="cursor-pointer hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>
      {items.length === 0 && (
        <div className="px-3 py-4 text-center text-xs text-muted-foreground">{emptyText}</div>
      )}
      {items.length > 0 && (
        <div className="max-h-60 space-y-0.5 overflow-y-auto p-1.5">
          {items.map((entry, idx) => {
            let rowKey = "";
            if (entry.kind === "file") {
              rowKey = `file-${entry.path}`;
            } else {
              rowKey = `skill-${entry.item.id}`;
            }
            return (
              <MentionRow
                key={rowKey}
                entry={entry}
                selected={idx === selectedIndex}
                mountedSkills={mountedSkills}
                onSelect={() => onSelect(entry)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
