import { Loader2, RefreshCw } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { GitBranchPopover } from "./GitBranchPopover";
export function GitControlBar() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const projectId = useSlice((s) => s.activeProjectId);
  const sessionId = useSlice((s) => s.activeSessionId || undefined);
  const status = useSlice((s) => s.gitStatus);
  const busy = useSlice((s) => s.gitBusy);
  if (!projectId || !status?.isGitRepo) return null;
  return (
    <div
      data-testid="solir-git-control-bar"
      className="flex shrink-0 items-center justify-between gap-2 text-xs"
    >
      <GitBranchPopover status={status} />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={busy}
        data-testid="solir-git-refresh-btn"
        aria-label={t("git.refreshStatusAria")}
        title={t("git.refreshStatusAria")}
        onClick={() => void dispatch({ kind: "git.status", projectId, sessionId })}
        className="size-6"
      >
        {busy && <Loader2 className="size-3 animate-spin" />}
        {!busy && <RefreshCw className="size-3" />}
      </Button>
    </div>
  );
}
