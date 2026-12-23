import { linkedWorkspaceSource } from "@solir/stave";
import { useSlice } from "../primitives/StaveContext";
import type { SessionSummary } from "@solir/protocol";
import { useI18n } from "../i18n";
export function LinkedBranch({ session }: { session: SessionSummary }) {
  const { t } = useI18n();
  const name = useSlice((s) => linkedWorkspaceSource(s.sessions, session)?.branch);
  return (
    <span className="max-w-[50%] truncate px-2" title={t("history.sameHelp")}>
      {name || t("history.sameCopy")}
    </span>
  );
}
