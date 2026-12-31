import { ChevronDown, MessagesSquare } from "lucide-react";
import type { ProjectThread } from "@solir/stave";
import { useState } from "react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { groupProjectThreads } from "../../lib/projectThreadGroups";
import { useSlice } from "../../primitives/StaveContext";
import { useCurrentMinute } from "../ui/relativeTime";
import { millis } from "../../lib/units";
import { ThreadLink } from "./ThreadCards";
import { OverviewDecision } from "./OverviewDecision";

export function threadKey(row: ProjectThread) {
  return row.child?.id || row.id;
}

const sections = [
  ["review", "threads.readyForReview"],
  ["waiting", "threads.waitingOnYou"],
  ["working", "threads.working"],
  ["landing", "threads.landing"],
  ["suggested", "threads.suggested"],
  ["idle", "threads.idle"],
  ["resolved", "threads.resolved"],
] as const;

const previewSize = 5;

function ThreadSection({
  section,
  rows,
  searching,
}: {
  readonly section: (typeof sections)[number];
  readonly rows: readonly ProjectThread[];
  readonly searching: boolean;
}) {
  const [group, key] = section;
  const { t } = useI18n();
  const [folded, setFolded] = useState(group === "resolved");
  const expanded = searching || !folded;
  return (
    <section className="mb-2" data-testid={"threads-" + group}>
      <h3>
        <button
          type="button"
          aria-expanded={expanded}
          disabled={!rows.length || searching}
          onClick={() => setFolded(!folded)}
          className="flex h-8 w-full items-center gap-2 rounded-md bg-foreground/[0.045] px-2 text-[13px] font-medium enabled:cursor-pointer enabled:hover:bg-foreground/[0.08]"
        >
          <ChevronDown
            className={cn(
              "size-3 text-muted-foreground",
              !expanded && "-rotate-90",
              !rows.length && "invisible"
            )}
          />
          {t(key)}{" "}
          <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span>
        </button>
      </h3>
      {!rows.length && (
        <p className="px-7 py-3 text-[13px] text-muted-foreground">{t("threads.waitingHint")}</p>
      )}
      {expanded && <ThreadRows rows={rows} searching={searching} />}
    </section>
  );
}

export function ThreadGroups({
  rows,
  query,
}: {
  readonly rows: readonly ProjectThread[];
  readonly query: string;
}) {
  const { t } = useI18n();
  const resolved = useSlice((s) => s.resolvedThreads);
  const minute = useCurrentMinute();
  if (!rows.length) {
    return (
      <div className="flex flex-col items-center gap-2 px-5 pt-10 text-center text-muted-foreground">
        <MessagesSquare className="size-6 opacity-60" strokeWidth={1.5} />
        <h3 className="text-sm font-medium text-foreground">{t("threads.empty")}</h3>
        <p className="max-w-60 text-[13px] leading-5">{t("threads.hint")}</p>
      </div>
    );
  }
  const grouped = groupProjectThreads(rows, query, resolved, minute * millis.minute);
  const searching = !!query.trim();
  const shown = sections.filter(
    ([group]) => grouped[group].length || (!searching && group === "waiting")
  );
  if (!shown.length)
    return <p className="p-4 text-center text-sm text-muted-foreground">{t("threads.noMatch")}</p>;
  return shown.map((section) => (
    <ThreadSection
      key={section[0]}
      section={section}
      rows={grouped[section[0]]}
      searching={searching}
    />
  ));
}

function ThreadRows({
  rows,
  searching,
}: {
  readonly rows: readonly ProjectThread[];
  readonly searching: boolean;
}) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);

  const limited = !searching && rows.length > previewSize;
  let shown = rows;
  if (limited && !all) shown = rows.slice(0, previewSize);
  return (
    <>
      {shown.map((row) => (
        <div key={threadKey(row)}>
          <ThreadLink row={row} compact />
          {row.status === "waiting_approval" && <OverviewDecision row={row} />}
        </div>
      ))}
      {limited && (
        <button
          type="button"
          className="w-full cursor-pointer rounded-md py-1.5 text-xs text-muted-foreground hover:bg-secondary"
          onClick={() => setAll(!all)}
        >
          {(!all && t("threads.showMore")) || t("sidebar.showLess")}
        </button>
      )}
    </>
  );
}
