import { GitBranch, MessageSquare, RotateCcw } from "lucide-react";
import type { StreamBlock } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";

function truncateTurnSnippet(raw: string): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= 220) return normalized;
  return `${normalized.slice(0, 219)}…`;
}

function formatCheckpointTag(block: StreamBlock): string | null {
  if (block.meta?.checkpointId) {
    return block.meta.checkpointId.slice(0, 12);
  }
  if (block.meta?.eventSeq && block.meta.eventSeq > 0) {
    return `#${block.meta.eventSeq}`;
  }
  return null;
}

function RevertCheckpointSummary({
  block,
  hasGitCheckpoint,
}: {
  readonly block: StreamBlock;
  readonly hasGitCheckpoint: boolean;
}) {
  const { t } = useI18n();
  const snippet = truncateTurnSnippet(block.content);
  const checkpointTag = formatCheckpointTag(block);

  return (
    <div className="space-y-2 rounded-xl border border-border/80 bg-secondary/45 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">{t("revert.targetLabel")}</span>
        <div className="flex items-center gap-1.5">
          {checkpointTag && (
            <Badge variant="outline" className="font-mono text-[10.5px]">
              {checkpointTag}
            </Badge>
          )}
          {hasGitCheckpoint && (
            <Badge variant="ok" className="gap-1 text-[10.5px]">
              <GitBranch className="size-3" />
              <span>{t("revert.gitAvailable")}</span>
            </Badge>
          )}
        </div>
      </div>
      {snippet && (
        <p
          data-testid="solir-revert-snippet"
          className="m-0 rounded-lg border border-border/70 bg-card/85 px-2.5 py-2 text-[12px] leading-relaxed text-foreground/90"
        >
          {snippet}
        </p>
      )}
      {!hasGitCheckpoint && (
        <p className="m-0 text-[11.5px] text-muted-foreground">{t("revert.chatOnlyNotice")}</p>
      )}
    </div>
  );
}

function RevertCheckpointActions({
  hasGitCheckpoint,
  busy,
  onRevert,
}: {
  readonly hasGitCheckpoint: boolean;
  readonly busy: boolean;
  readonly onRevert: (revertGit: boolean, revertChat: boolean) => void;
}) {
  const { t } = useI18n();

  return (
    <div className="flex flex-col gap-2">
      {hasGitCheckpoint && (
        <Button
          type="button"
          data-testid="solir-revert-chat-and-code-btn"
          disabled={busy}
          onClick={() => onRevert(true, true)}
          className="w-full justify-start gap-2"
        >
          <RotateCcw className="size-3.5 shrink-0" />
          <span>{t("revert.chatAndCode")}</span>
        </Button>
      )}
      {hasGitCheckpoint && (
        <Button
          type="button"
          variant="outline"
          data-testid="solir-revert-code-only-btn"
          disabled={busy}
          onClick={() => onRevert(true, false)}
          className="w-full justify-start gap-2"
        >
          <GitBranch className="size-3.5 shrink-0" />
          <span>{t("revert.codeOnly")}</span>
        </Button>
      )}
      <Button
        type="button"
        variant="secondary"
        data-testid="solir-revert-chat-only-btn"
        disabled={busy}
        onClick={() => onRevert(false, true)}
        className="w-full justify-start gap-2"
      >
        <MessageSquare className="size-3.5 shrink-0" />
        <span>{t("revert.chatOnly")}</span>
      </Button>
    </div>
  );
}

export function RevertCheckpointDialog({
  open,
  block,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly block: StreamBlock | null;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const sessionReverting = useSlice((s) => s.sessionReverting);

  if (!block) return null;

  const hasGitCheckpoint = Boolean(block.meta?.hasGitCheckpoint);

  const handleRevert = (revertGit: boolean, revertChat: boolean) => {
    void dispatch({
      kind: "session.revert",
      sessionId: block.sessionId,
      checkpointId: block.meta?.checkpointId,
      upToSeq: block.meta?.eventSeq,
      revertGit,
      revertChat,
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="solir-revert-checkpoint-dialog" className="max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <RotateCcw className="size-4 shrink-0 text-primary" />
            <DialogTitle>{t("revert.dialogTitle")}</DialogTitle>
          </div>
          <DialogDescription>{t("revert.dialogDesc")}</DialogDescription>
        </DialogHeader>

        <RevertCheckpointSummary block={block} hasGitCheckpoint={hasGitCheckpoint} />
        <RevertCheckpointActions
          hasGitCheckpoint={hasGitCheckpoint}
          busy={sessionReverting}
          onRevert={handleRevert}
        />

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={sessionReverting}
            onClick={() => onOpenChange(false)}
          >
            {t("revert.cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
