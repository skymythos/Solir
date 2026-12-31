import type { ProjectThread } from "@solir/stave";
import { useI18n } from "../../i18n";
import { groupProjectThreads } from "../../lib/projectThreadGroups";
import { useSlice } from "../../primitives/StaveContext";
import { useCurrentMinute } from "../ui/relativeTime";
import { millis } from "../../lib/units";

function overviewLine(
  groups: ReturnType<typeof groupProjectThreads>,
  t: ReturnType<typeof useI18n>["t"]
) {
  const waiting = groups.waiting.filter((row) => row.status === "waiting_approval").length;
  if (waiting === 1) return t("threads.awaitingOne");
  if (waiting) return t("threads.awaitingMany", { count: waiting });
  if (groups.waiting.length) return t("threads.needsInput");
  if (groups.review.length) return t("threads.readyHint");
  if (groups.landing.length) return t("threads.landingHint");
  return progressLine(groups, t);
}

function progressLine(
  groups: ReturnType<typeof groupProjectThreads>,
  t: ReturnType<typeof useI18n>["t"]
) {
  const running = groups.working.length;
  if (running === 1) return t("threads.workingOne");
  if (running === 2) return t("threads.workingTwo");
  if (running) return t("threads.workingMany", { count: running });
  if (groups.suggested.length) return t("threads.suggestionsHint");
  const rows = groups.idle;
  if (!rows.length || !rows.every((row) => row.status === "completed"))
    return t("threads.overviewHint");
  if (rows.length === 2) return t("threads.doneTwo");
  return t("threads.doneHint");
}

export function OverviewIntro({ rows }: { readonly rows: readonly ProjectThread[] }) {
  const { t } = useI18n();
  const resolved = useSlice((s) => s.resolvedThreads);
  const minute = useCurrentMinute();
  const groups = groupProjectThreads(rows, "", resolved, minute * millis.minute);
  return (
    <div className="px-2.5 pt-1.5 pb-6">
      <h2 className="text-[20px] font-semibold tracking-tight">{t("threads.overviewTitle")}</h2>
      <p aria-live="polite" className="mt-1 text-[13px] text-muted-foreground">
        {overviewLine(groups, t)}
      </p>
    </div>
  );
}
