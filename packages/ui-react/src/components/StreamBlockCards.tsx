import { useState } from "react";
import type { StreamBlock, TurnForkWorktreeMode } from "@solir/protocol";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GitFork,
  Loader2,
  MessageSquarePlus,
  Quote,
  ShieldAlert,
  Terminal,
  XCircle,
} from "lucide-react";
import type { MessageKey } from "../i18n";
import { formatToolContent } from "../lib/formatToolContent";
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
}) {
  const modelLabel = p.block.meta?.model ?? p.block.cli ?? "Solir";
  const isStreaming = Boolean(p.block.streaming);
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
        </div>
      )}
    </article>
  );
}

function ToolStatusIcon(p: { isRunning: boolean; isError: boolean }) {
  if (p.isRunning) return <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />;
  if (p.isError) return <XCircle className="size-3.5 shrink-0 text-destructive" />;
  return <Terminal className="size-3.5 shrink-0 text-[var(--ok)]" />;
}

function resolveToolLabel(block: StreamBlock, isError: boolean, t: TranslateFn): string {
  const name = block.meta?.command ?? block.title ?? t("stream.toolCall");
  if (block.streaming) return `${t("stream.toolRunning")} ${name}`;
  if (isError) return `${t("stream.toolFailed")} ${name}`;
  return `${t("stream.toolDone")} ${name}`;
}

function buildToolSections(content: string, t: TranslateFn): { label?: string; text: string }[] {
  const fmt = formatToolContent(content);
  if (fmt.raw) return [{ text: fmt.raw }];
  const both = Boolean(fmt.args && fmt.output);
  const list: { label?: string; text: string }[] = [];
  if (fmt.args) {
    list.push({ label: (both && t("stream.toolArgs")) || undefined, text: fmt.args });
  }
  if (fmt.output) {
    list.push({ label: (both && t("stream.toolOutput")) || undefined, text: fmt.output });
  }
  return list;
}

function ToolDetailBody(p: { content: string; t: TranslateFn }) {
  const sections = buildToolSections(p.content, p.t);
  return (
    <div className="mt-2 w-full min-w-0 max-w-full space-y-2">
      {sections.map((sec, i) => (
        <div
          key={`${sec.label ?? "raw"}-${i}`}
          className="w-full min-w-0 max-w-full overflow-hidden rounded-lg border border-border/80 bg-card/85"
        >
          {Boolean(sec.label) && (
            <div className="border-b border-border/60 bg-secondary/45 px-2.5 py-1 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
              {sec.label}
            </div>
          )}
          <pre className="solir-thin-scroll m-0 max-h-56 w-full max-w-full overflow-x-hidden overflow-y-auto px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/95">
            {sec.text}
          </pre>
        </div>
      ))}
    </div>
  );
}

function resolveToolCardClass(isError: boolean, expanded: boolean): string {
  let tone = "border-border/80 bg-secondary/40";
  if (isError) tone = "border-destructive/30 bg-destructive/[0.04]";
  let pad = "py-1.5";
  if (expanded) pad = "py-2";
  return `w-full min-w-0 max-w-full overflow-hidden rounded-xl border px-3 ${pad} ${tone}`;
}

export function ToolCallStepBlock(p: {
  block: StreamBlock;
  t: TranslateFn;
  onToggleCollapse: () => void;
}) {
  const isError = p.block.meta?.status === "rejected" || Boolean(p.block.meta?.isError);
  const expanded = !p.block.collapsed && Boolean(p.block.content);
  const durationMs = p.block.meta?.durationMs;
  return (
    <div className={resolveToolCardClass(isError, expanded)}>
      <button
        type="button"
        onClick={p.onToggleCollapse}
        className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 text-left text-xs"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <ToolStatusIcon isRunning={Boolean(p.block.streaming)} isError={isError} />
          <span className="truncate font-mono text-[12px] text-foreground/90">
            {resolveToolLabel(p.block, isError, p.t)}
          </span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground">
          {durationMs !== undefined && <Badge variant="ok">{durationMs}ms</Badge>}
          {Boolean(p.block.collapsed) && <ChevronRight className="size-3.5" />}
          {!p.block.collapsed && <ChevronDown className="size-3.5" />}
        </span>
      </button>
      {expanded && <ToolDetailBody content={p.block.content} t={p.t} />}
    </div>
  );
}
