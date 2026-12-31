import { approvalStatus, turnPhase } from "@solir/protocol";
import { MessageActions } from "./MessageActions";
import { CliBrandIcon, resolveCliDisplayName } from "./CliBrandIcon";
import type { StreamBlock } from "@solir/protocol";
import { ShieldAlert } from "lucide-react";
import type { MessageKey } from "../i18n";
import { useSlice } from "../primitives/StaveContext";
import { MarkdownTurn } from "./MarkdownInlineLink";
import { MarkdownContent } from "./MarkdownContent";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

export type TranslateFn = (key: MessageKey) => string;

function resolveApprovalBadge(status: string, t: TranslateFn) {
  if (status === approvalStatus.approved)
    return { variant: "ok" as const, label: t("approval.approved") };
  return { variant: "destructive" as const, label: t("approval.rejected") };
}

export function ApprovalBlockCard(p: {
  block: StreamBlock;
  approvalId: string;
  t: TranslateFn;
  onOpenApproval: (approvalId: string) => void;
}) {
  const status = useSlice((s) => s.approvalsById[p.approvalId]?.status) ?? "pending";
  const isResolved = status !== "pending";
  const badge = resolveApprovalBadge(status, p.t);
  return (
    <div className="w-full min-w-0 max-w-full rounded-xl border border-primary/45 bg-accent/55 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="size-4 text-primary" />
          <span className="font-sans text-sm font-semibold text-foreground">
            {p.block.title ?? p.t("approval.blockDefaultTitle")}
          </span>
        </div>
        {isResolved && <Badge variant={badge.variant}>{badge.label}</Badge>}
        {!isResolved && (
          <Button size="sm" onClick={() => p.onOpenApproval(p.approvalId)}>
            {p.t("approval.review")}
          </Button>
        )}
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{p.block.content}</p>
    </div>
  );
}

function AssistantBody(p: { block: StreamBlock; isStreaming: boolean; t: TranslateFn }) {
  if (p.block.content)
    return (
      <MarkdownTurn value={p.block.meta}>
        <MarkdownContent content={p.block.content} />
      </MarkdownTurn>
    );
  if (!p.isStreaming) return null;
  return (
    <div className="flex items-center gap-2 py-0.5 text-[13px] text-muted-foreground">
      <span className="inline-flex items-center gap-1" aria-hidden="true">
        <span className="size-1.5 animate-pulse rounded-full bg-primary/75" />
        <span className="size-1.5 animate-pulse rounded-full bg-primary/50 [animation-delay:150ms]" />
        <span className="size-1.5 animate-pulse rounded-full bg-primary/30 [animation-delay:300ms]" />
      </span>
      <span>{p.t("stream.thinkingIndicator")}</span>
    </div>
  );
}

function MessageSource(p: { readonly block: StreamBlock }) {
  const cli = p.block.cli || "";
  const runtime = resolveCliDisplayName(cli);
  const modelLabel = p.block.meta?.model;
  const created = Date.parse(p.block.createdAt);
  const isStreaming = Boolean(p.block.streaming);
  return (
    <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground/75">
        {isStreaming && (
          <span className="size-1.5 animate-pulse rounded-full bg-primary" aria-hidden="true" />
        )}
        {cli && (
          <>
            <CliBrandIcon monochrome cliId={cli} className="size-3.5" />
            <span className="shrink-0">{runtime}</span>
          </>
        )}
        {modelLabel && modelLabel !== cli && (
          <span className="truncate font-normal text-muted-foreground" title={modelLabel}>
            {modelLabel}
          </span>
        )}
        {!modelLabel && !cli && <span>Solir</span>}
      </span>
      {Number.isFinite(created) && (
        <time className="shrink-0 tabular-nums" dateTime={p.block.createdAt}>
          {new Date(created).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </time>
      )}
    </div>
  );
}
export function AssistantMessageBlock(p: {
  block: StreamBlock;
  t: TranslateFn;
  onQuote: () => void;
  onOpenSideChat: () => void;
}) {
  const isStreaming = Boolean(p.block.streaming);
  const isCommentary = p.block.meta?.phase === turnPhase.commentary;
  if (isCommentary) {
    return (
      <div
        data-block-phase="commentary"
        className="w-full min-w-0 max-w-full text-[13.5px] leading-relaxed text-muted-foreground"
      >
        <AssistantBody block={p.block} isStreaming={isStreaming} t={p.t} />
      </div>
    );
  }
  const showActions = !isStreaming && Boolean(p.block.content);
  return (
    <article className="group w-full min-w-0 max-w-full space-y-2">
      <MessageSource block={p.block} />
      <AssistantBody block={p.block} isStreaming={isStreaming} t={p.t} />
      {showActions && (
        <MessageActions
          block={p.block}
          t={p.t}
          onQuote={p.onQuote}
          onOpenSideChat={p.onOpenSideChat}
        />
      )}
    </article>
  );
}
