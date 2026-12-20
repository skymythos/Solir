import { CopyButton } from "./CopyButton";
import { MessageSquarePlus, Pencil, Quote, RotateCcw } from "lucide-react";
import type { StreamBlock } from "@solir/protocol";
import { cn } from "../lib/utils";
import { ProjectDecisionAction } from "./ProjectDecisionAction";
import type { TranslateFn } from "../i18n";
import { Button } from "./ui/button";

export function MessageActions({
  block,
  t,
  onQuote,
  onEdit,
  onOpenSideChat,
  onRevert,
}: {
  readonly block: StreamBlock;
  readonly t: TranslateFn;
  readonly onQuote: () => void;
  readonly onEdit?: () => void;
  readonly onOpenSideChat?: () => void;
  readonly onRevert?: () => void;
}) {
  const user = block.role === "user";
  return (
    <div
      className={cn(
        "flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100",
        !user && "-ml-1.5"
      )}
    >
      <CopyButton content={block.content} />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        title={t("stream.quote")}
        aria-label={t("stream.quote")}
        onClick={onQuote}
      >
        <Quote />
      </Button>
      <ProjectDecisionAction block={block} />
      {onEdit && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={t("stream.editMessage")}
          aria-label={t("stream.editMessage")}
          data-testid="solir-user-edit-btn"
          onClick={onEdit}
        >
          <Pencil />
        </Button>
      )}
      {onOpenSideChat && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={t("stream.sideChatFollowup")}
          aria-label={t("stream.sideChatFollowup")}
          onClick={onOpenSideChat}
        >
          <MessageSquarePlus />
        </Button>
      )}
      {onRevert && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={t("stream.revertCheckpoint")}
          aria-label={t("stream.revertCheckpoint")}
          data-testid="solir-user-revert-btn"
          onClick={onRevert}
        >
          <RotateCcw />
        </Button>
      )}
    </div>
  );
}
