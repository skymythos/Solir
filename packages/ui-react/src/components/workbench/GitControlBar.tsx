import { useState, type KeyboardEvent } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { GitBranchPopover } from "./GitBranchPopover";
import { GitChangesList } from "./GitChangesList";

function optionalSessionId(id: string): string | undefined {
  const trimmed = id.trim();
  if (!trimmed) return undefined;
  return trimmed;
}

function GitSyncButtons({
  projectId,
  sessionId,
  stashCount,
  busy,
}: {
  readonly projectId: string;
  readonly sessionId?: string;
  readonly stashCount: number;
  readonly busy: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="flex flex-wrap items-center gap-1">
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
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        data-testid="solir-git-pull-btn"
        onClick={() =>
          void dispatch({ kind: "git.logAndSync", projectId, sessionId, action: "pull" })
        }
        className="h-6 gap-1 px-1.5 text-[11px]"
      >
        <ArrowDownToLine className="size-3" />
        <span>{t("git.pull")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        data-testid="solir-git-push-btn"
        onClick={() =>
          void dispatch({ kind: "git.logAndSync", projectId, sessionId, action: "push" })
        }
        className="h-6 gap-1 px-1.5 text-[11px]"
      >
        <ArrowUpFromLine className="size-3" />
        <span>{t("git.push")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        data-testid="solir-git-stash-push-btn"
        onClick={() => void dispatch({ kind: "git.stash", projectId, sessionId, action: "push" })}
        className="h-6 gap-1 px-1.5 text-[11px]"
      >
        <Archive className="size-3" />
        <span>{t("git.stashPush")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        data-testid="solir-git-stash-pop-btn"
        onClick={() => void dispatch({ kind: "git.stash", projectId, sessionId, action: "pop" })}
        className="h-6 gap-1 px-1.5 text-[11px]"
      >
        <ArchiveRestore className="size-3" />
        <span>{t("git.stashPop")}</span>
        {stashCount > 0 && (
          <Badge variant="secondary" className="px-1 py-0 text-[9.5px]">
            {stashCount}
          </Badge>
        )}
      </Button>
    </div>
  );
}

function GitCommitRow({
  projectId,
  sessionId,
  busy,
}: {
  readonly projectId: string;
  readonly sessionId?: string;
  readonly busy: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [commitMessage, setCommitMessage] = useState("");
  const trimmedMsg = commitMessage.trim();

  const submitCommit = () => {
    if (!trimmedMsg || busy) return;
    void dispatch({ kind: "git.commit", projectId, sessionId, message: trimmedMsg });
    setCommitMessage("");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitCommit();
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <input
        type="text"
        value={commitMessage}
        data-testid="solir-git-commit-input"
        placeholder={t("git.commitPlaceholder")}
        aria-label={t("git.commitPlaceholder")}
        onChange={(e) => setCommitMessage(e.target.value)}
        onKeyDown={handleKeyDown}
        className="h-7 min-w-[140px] flex-1 rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
      />
      <Button
        type="button"
        size="sm"
        disabled={!trimmedMsg || busy}
        data-testid="solir-git-commit-btn"
        onClick={submitCommit}
        className="h-7 shrink-0 gap-1 px-2.5 text-[11px]"
      >
        <Check className="size-3" />
        <span>{t("git.commit")}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        data-testid="solir-git-stage-all-btn"
        onClick={() =>
          void dispatch({ kind: "git.stageUnstage", projectId, sessionId, stage: true, all: true })
        }
        className="h-7 shrink-0 px-2 text-[11px]"
      >
        {t("git.stageAll")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        data-testid="solir-git-unstage-all-btn"
        onClick={() =>
          void dispatch({ kind: "git.stageUnstage", projectId, sessionId, stage: false, all: true })
        }
        className="h-7 shrink-0 px-2 text-[11px]"
      >
        {t("git.unstageAll")}
      </Button>
    </div>
  );
}

export function GitControlBar() {
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const gitStatus = useSlice((s) => s.gitStatus);
  const gitBranches = useSlice((s) => s.gitBranches);
  const gitBusy = useSlice((s) => s.gitBusy);
  const gitLastDetail = useSlice((s) => s.gitLastDetail);

  if (!activeProjectId) return null;
  if (gitStatus && !gitStatus.isGitRepo) return null;

  const sessionId = optionalSessionId(activeSessionId);

  return (
    <div
      data-testid="solir-git-control-bar"
      className="shrink-0 space-y-2 rounded-xl border border-border bg-card p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <GitBranchPopover
          projectId={activeProjectId}
          sessionId={sessionId}
          status={gitStatus}
          branches={gitBranches}
          busy={gitBusy}
        />
        <GitSyncButtons
          projectId={activeProjectId}
          sessionId={sessionId}
          stashCount={gitStatus?.stashCount ?? 0}
          busy={gitBusy}
        />
      </div>

      <GitCommitRow projectId={activeProjectId} sessionId={sessionId} busy={gitBusy} />

      {gitLastDetail && (
        <div
          data-testid="solir-git-detail"
          className="truncate font-mono text-[10.5px] text-muted-foreground"
        >
          {gitLastDetail}
        </div>
      )}

      {gitStatus && (
        <GitChangesList
          projectId={activeProjectId}
          sessionId={sessionId}
          files={gitStatus.files}
          busy={gitBusy}
        />
      )}
    </div>
  );
}
