import { useState } from "react";
import type { StreamBlock, TurnForkWorktreeMode } from "@solir/protocol";
import {
  Check,
  Copy,
  GitFork,
  MessageSquarePlus,
  Quote,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";
import type { MessageKey } from "../i18n";
import { useSlice } from "../primitives/StaveContext";
import { MarkdownContent } from "./MarkdownContent";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

export type TranslateFn = (key: MessageKey) => string;

const ACTION_BTN = "inline-flex cursor-pointer items-center gap-1 hover:text-foreground";
const FORK_MODES: readonly { readonly mode: TurnForkWorktreeMode; readonly key: MessageKey }[] = [
  { mode: "current", key: "stream.forkCurrent" },
  { mode: "same_worktree", key: "stream.forkSameWorktree" },
  { mode: "new_worktree", key: "stream.forkNewWorktree" },
];

function resolveApprovalBadge(status: string, t: TranslateFn) {
  if (status === "approved") return { variant: "ok" as const, label: t("approval.approved") };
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

function AssistantBody(p: { content: string; isStreaming: boolean; t: TranslateFn }) {
  if (p.content) return <MarkdownContent content={p.content} />;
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

function ForkActionMenu(p: { t: TranslateFn; onFork: (mode: TurnForkWorktreeMode) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex items-center">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={ACTION_BTN}
      >
        <GitFork className="size-3" />
        <span>{p.t("stream.forkHere")}</span>
      </button>
      {open && (
        <div
          role="menu"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
          }}
          className="absolute bottom-full left-0 z-30 mb-1 w-52 space-y-0.5 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl"
        >
          {FORK_MODES.map((entry) => (
            <button
              key={entry.mode}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                p.onFork(entry.mode);
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-secondary/80"
            >
              <GitFork className="size-3 shrink-0 text-muted-foreground" />
              <span>{p.t(entry.key)}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

function CopyActionButton(p: { content: string; t: TranslateFn }) {
  const [copied, setCopied] = useState(false);
  let label = p.t("stream.copy");
  if (copied) label = p.t("stream.copied");
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(p.content);
        setCopied(true);
      }}
      onMouseLeave={() => setCopied(false)}
      className={ACTION_BTN}
    >
      {copied && <Check className="size-3 text-[var(--ok)]" />}
      {!copied && <Copy className="size-3" />}
      <span>{label}</span>
    </button>
  );
}

export function AssistantMessageBlock(p: {
  block: StreamBlock;
  t: TranslateFn;
  onQuote: () => void;
  onOpenSideChat: () => void;
  onFork: (mode: TurnForkWorktreeMode) => void;
  onRevert?: () => void;
}) {
  const modelLabel = p.block.meta?.model ?? p.block.cli ?? "Solir";
  const isStreaming = Boolean(p.block.streaming);
  const isCommentary = p.block.meta?.phase === "commentary";
  if (isCommentary) {
    return (
      <div
        data-block-phase="commentary"
        className="w-full min-w-0 max-w-full text-[13.5px] leading-relaxed text-muted-foreground"
      >
        <AssistantBody content={p.block.content} isStreaming={isStreaming} t={p.t} />
      </div>
    );
  }
  const showActions = !isStreaming && Boolean(p.block.content);
  return (
    <article className="group w-full min-w-0 max-w-full space-y-2 py-1">
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/75 px-2.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
          {isStreaming && (
            <span className="size-1.5 animate-pulse rounded-full bg-primary" aria-hidden="true" />
          )}
          <span>{modelLabel}</span>
        </span>
      </div>
      <AssistantBody content={p.block.content} isStreaming={isStreaming} t={p.t} />
      {showActions && (
        <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11.5px] text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100">
          <CopyActionButton content={p.block.content} t={p.t} />
          <button type="button" onClick={p.onQuote} className={ACTION_BTN}>
            <Quote className="size-3" />
            <span>{p.t("stream.quote")}</span>
          </button>
          <button type="button" onClick={p.onOpenSideChat} className={ACTION_BTN}>
            <MessageSquarePlus className="size-3" />
            <span>{p.t("stream.sideChatFollowup")}</span>
          </button>
          <ForkActionMenu t={p.t} onFork={p.onFork} />
          {p.onRevert && (
            <button
              type="button"
              data-testid="solir-assistant-revert-btn"
              onClick={p.onRevert}
              className={ACTION_BTN}
            >
              <RotateCcw className="size-3" />
              <span>{p.t("stream.revertCheckpoint")}</span>
            </button>
          )}
        </div>
      )}
    </article>
  );
}
