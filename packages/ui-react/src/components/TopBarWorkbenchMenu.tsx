import { localProjectMain, projectThreads } from "@solir/stave";
import { projectThreadGroup } from "../lib/projectThreadGroups";
import { ListTree } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { WorkspaceLayoutControls } from "./WorkspaceLayoutControls";

export function SummaryToggle() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.summaryOpen);
  const main = useSlice(localProjectMain);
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
  return (
    <button
      type="button"
      aria-label={t("activity.summary")}
      aria-pressed={!!open}
      title={t("activity.summary")}
      onClick={() => void dispatch({ kind: "ui.toggleSummary" })}
      className="relative inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
    >
      <ListTree className="size-4" />
      {(pending || waiting) && (
        <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[var(--warn)]" />
      )}
    </button>
  );
}

export function TopBarWorkbenchMenu() {
  return (
    <div className="relative flex items-center gap-0.5">
      <SummaryToggle />
      <WorkspaceLayoutControls />
    </div>
  );
}
