import type { GitFileStatusSummary } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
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

function stageLabel(file: GitFileStatusSummary): MessageKey {
  if (file.conflicted) return "review.conflicted";
  if (!isStaged(file)) return "review.unstaged";
  if (hasUnstagedWork(file)) return "review.mixed";
  return "review.staged";
}

export function GitChangesList({ files }: { readonly files: readonly GitFileStatusSummary[] }) {
  const { t } = useI18n();
  if (files.length === 0) return null;

  return (
    <div
      data-testid="solir-git-changes-list"
      className="solir-thin-scroll max-h-32 space-y-0.5 overflow-y-auto border-t border-border/70 pt-1.5"
    >
      {files.map((file) => {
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
              <span className="truncate font-mono text-foreground" title={file.path}>
                {file.path}
              </span>
            </div>
            <span className="ms-auto shrink-0 text-muted-foreground">{t(stageLabel(file))}</span>
          </div>
        );
      })}
    </div>
  );
}
