import { Minus, Plus, RotateCcw } from "lucide-react";
import type { GitFileStatusSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";

function isStaged(file: GitFileStatusSummary): boolean {
  const code = file.stagedCode.trim();
  return code.length > 0 && code !== "?";
}

function hasUnstagedWork(file: GitFileStatusSummary): boolean {
  if (file.untracked) return true;
  return file.unstagedCode.trim().length > 0;
}

function formatStatusCode(file: GitFileStatusSummary): string {
  if (file.conflicted) return "!";
  if (file.untracked) return "?";
  const staged = file.stagedCode.trim();
  const unstaged = file.unstagedCode.trim();
  if (staged && unstaged) return `${staged}${unstaged}`;
  if (staged) return staged;
  if (unstaged) return unstaged;
  return "M";
}

function statusBadgeVariant(file: GitFileStatusSummary): BadgeProps["variant"] {
  if (file.conflicted) return "destructive";
  if (isStaged(file) && !hasUnstagedWork(file)) return "ok";
  if (file.untracked) return "warn";
  return "secondary";
}

export interface GitChangesListProps {
  readonly projectId: string;
  readonly sessionId?: string;
  readonly files: readonly GitFileStatusSummary[];
  readonly busy: boolean;
}

export function GitChangesList({ projectId, sessionId, files, busy }: GitChangesListProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  if (files.length === 0) return null;

  return (
    <div
      data-testid="solir-git-changes-list"
      className="solir-thin-scroll max-h-32 space-y-0.5 overflow-y-auto border-t border-border/70 pt-1.5"
    >
      {files.map((file) => {
        const staged = isStaged(file);
        const unstaged = hasUnstagedWork(file);
        return (
          <div
            key={file.path}
            data-testid={`solir-git-file-${file.path}`}
            className="flex items-center justify-between gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] hover:bg-secondary/60"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <Badge variant={statusBadgeVariant(file)} className="px-1 py-0 text-[9.5px]">
                {formatStatusCode(file)}
              </Badge>
              <span className="truncate font-mono text-foreground">{file.path}</span>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              {unstaged && (
                <button
                  type="button"
                  disabled={busy}
                  data-testid={`solir-git-stage-${file.path}`}
                  aria-label={t("git.stageFileAria", { path: file.path })}
                  title={t("git.stageFileAria", { path: file.path })}
                  onClick={() =>
                    void dispatch({
                      kind: "git.stageUnstage",
                      projectId,
                      sessionId,
                      paths: [file.path],
                      stage: true,
                    })
                  }
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-[var(--ok)] disabled:opacity-40"
                >
                  <Plus className="size-3" />
                </button>
              )}
              {staged && (
                <button
                  type="button"
                  disabled={busy}
                  data-testid={`solir-git-unstage-${file.path}`}
                  aria-label={t("git.unstageFileAria", { path: file.path })}
                  title={t("git.unstageFileAria", { path: file.path })}
                  onClick={() =>
                    void dispatch({
                      kind: "git.stageUnstage",
                      projectId,
                      sessionId,
                      paths: [file.path],
                      stage: false,
                    })
                  }
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40"
                >
                  <Minus className="size-3" />
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                data-testid={`solir-git-discard-${file.path}`}
                aria-label={t("git.discardFileAria", { path: file.path })}
                title={t("git.discardFileAria", { path: file.path })}
                onClick={() =>
                  void dispatch({
                    kind: "git.discard",
                    projectId,
                    sessionId,
                    paths: [file.path],
                    includeUntracked: file.untracked,
                  })
                }
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-destructive/15 hover:text-destructive disabled:opacity-40"
              >
                <RotateCcw className="size-3" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
