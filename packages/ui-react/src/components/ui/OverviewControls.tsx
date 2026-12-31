import { localProjectMain, projectThreads } from "@solir/stave";
import { ListChecks, ListTree, Settings } from "lucide-react";
import { projectThreadGroup } from "../../lib/projectThreadGroups";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";

const action =
  "relative inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground";

function Attention() {
  const { t } = useI18n();
  return (
    <span
      aria-label={t("threads.waitingOnYou")}
      data-testid="overview-attention"
      className="absolute top-1 right-1 size-1.5 rounded-full bg-[var(--warn)]"
    />
  );
}

export function SummaryToggle() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.summaryOpen);
  const main = useSlice(localProjectMain);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const pending = useSlice((s) =>
    Object.values(s.approvalsById).some(
      (a) => a.status === "pending" && (!main || a.sessionId === main.id)
    )
  );
  const waiting = useSlice(
    (s) =>
      !s.summaryOpen &&
      projectThreads(s).some((row) => projectThreadGroup(row.status) === "waiting")
  );
  if (!main)
    return (
      <button
        type="button"
        aria-label={t("activity.summary")}
        aria-pressed={!!open}
        title={t("activity.summary")}
        onClick={() => void dispatch({ kind: "ui.toggleSummary" })}
        className={action}
      >
        <ListTree className="size-4" />
        {pending && <Attention />}
      </button>
    );
  function toggle() {
    if (open) return void dispatch({ kind: "ui.toggleSummary", open: false });
    void dispatch({ kind: "project.threads", viewKey, pane: "threads" });
  }
  return (
    <>
      <button
        type="button"
        data-testid="project-overview-toggle"
        aria-pressed={!!open}
        aria-label={t("threads.overview")}
        title={t("threads.overview")}
        className={action}
        onClick={toggle}
      >
        <ListChecks className="size-4" />
        <span className="hidden sm:inline">{t("threads.overview")}</span>
        {!open && (pending || waiting || main.pendingApproval) && <Attention />}
      </button>
      <button
        type="button"
        data-testid="project-settings"
        aria-label={t("threads.settings")}
        title={t("threads.settings")}
        className={action}
        onClick={() => void dispatch({ kind: "nav.setSettingsSection", section: "projects" })}
      >
        <Settings className="size-4" />
      </button>
    </>
  );
}
