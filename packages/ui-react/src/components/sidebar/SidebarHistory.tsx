import { useContext } from "react";
import { MessageSquareText } from "lucide-react";
import type { SessionSearchHitSummary } from "@solir/protocol";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useSidebarHistory } from "../../primitives/useConversationFind";
import { useI18n } from "../../i18n";
import { SearchResultSelection } from "./SidebarSessionRow";
import { moveSidebarFocus } from "./useSidebarGroups";
import { openHistoryHit } from "../dialogs/SpotlightCommandActions";

function snippet(text: string, query: string) {
  const start = text.toLowerCase().indexOf(query.toLowerCase());
  if (start < 0) return text;
  const end = start + query.length;
  return (
    <>
      {text.slice(0, start)}
      <mark className="rounded-sm bg-[var(--accent)]/15 font-medium text-foreground">
        {text.slice(start, end)}
      </mark>
      {text.slice(end)}
    </>
  );
}

function MessageHit({
  hit,
  query,
}: {
  readonly hit: SessionSearchHitSummary;
  readonly query: string;
}) {
  const dispatch = useDispatch();
  const done = useContext(SearchResultSelection);
  const open = () => {
    done?.();
    void openHistoryHit(dispatch, hit, query);
  };
  return (
    <button
      type="button"
      data-sidebar-row="history"
      className="flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-secondary"
      onKeyDown={moveSidebarFocus}
      onClick={open}
    >
      <MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        <span className="block truncate text-[13px]">{hit.title || hit.cli}</span>
        <span className="line-clamp-2 text-xs leading-4 break-words text-muted-foreground">
          {snippet(hit.snippet, query)}
        </span>
      </span>
    </button>
  );
}

export function SidebarHistory({ empty }: { readonly empty: boolean }) {
  const { t } = useI18n();
  const query = useSlice((s) => s.searchQuery.trim());
  const sessions = useSlice((s) => s.sessions);
  const { busy, results } = useSidebarHistory(query);
  const hits = results.filter(
    (hit) =>
      hit.blockId &&
      sessions.some(
        (s) => s.id === hit.sessionId && !s.archived && s.executionEnv !== "remote" && !s.sshHostId
      )
  );
  if (busy)
    return (
      <output className="block px-2.5 text-xs text-muted-foreground">
        {t("chatFind.searching")}
      </output>
    );
  if (!hits.length)
    return (
      empty && <p className="px-2.5 text-xs text-muted-foreground">{t("sidebar.noMatches")}</p>
    );
  return (
    <section className="space-y-0.5" aria-label={t("sidebar.messages")}>
      <h2 className="flex h-7 items-center px-2.5 text-xs font-medium text-muted-foreground">
        {t("sidebar.messages")}
      </h2>
      {hits.map((hit) => (
        <MessageHit key={hit.sessionId} hit={hit} query={query} />
      ))}
    </section>
  );
}
