import { type RefObject } from "react";
import { GitBranch, ChevronUp, LoaderCircle, RotateCcw } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice, useDispatch } from "../../primitives/StaveContext";
import { useHistoryCursor } from "../../primitives/useHistoryCursor";

function ParentLink({ sid }: { readonly sid: string }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const parent = useSlice((s) => {
    const current = s.sessions.find((row) => row.id === sid);
    if (!current?.parentSeq || current.sideChat) return;
    return s.sessions.find((row) => row.id === current.parentSessionId && !row.archived);
  });

  if (!parent) return null;
  return (
    <div className="flex h-10 items-center justify-center">
      <button
        type="button"
        className="inline-flex max-w-full items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent"
        onClick={() => void dispatch({ kind: "session.select", sessionId: parent.id })}
      >
        <GitBranch size={13} />
        <span className="truncate">{t("history.from", { title: parent.title })}</span>
      </button>
    </div>
  );
}

function PageLabel({ loading, failed }: { loading: boolean; failed: boolean }) {
  const { t } = useI18n();
  if (loading)
    return (
      <>
        <LoaderCircle size={13} className="motion-safe:animate-spin" />
        {t("history.loading")}
      </>
    );
  if (failed)
    return (
      <>
        <RotateCcw size={13} />
        {t("history.retry")}
      </>
    );
  return (
    <>
      <ChevronUp size={13} />
      {t("history.earlier")}
    </>
  );
}
export function HistoryBoundary({
  viewportRef,
}: {
  readonly viewportRef: RefObject<HTMLDivElement | null>;
}) {
  const sid = useSlice((s) => s.activeSessionId);
  const { page, loading, load } = useHistoryCursor(viewportRef, sid);
  if (!page?.cursor && !page?.failed && !loading) return <ParentLink sid={sid} />;
  return (
    <div
      className="flex h-9 items-center justify-center text-xs text-muted-foreground"
      aria-live="polite"
    >
      <button
        type="button"
        disabled={Boolean(loading)}
        className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 hover:bg-accent hover:text-foreground disabled:pointer-events-none"
        onClick={load}
      >
        <PageLabel loading={!!loading} failed={!!page?.failed} />
      </button>
    </div>
  );
}
