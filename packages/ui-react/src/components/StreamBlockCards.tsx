import { useState } from "react";
import type { StreamBlock } from "@solir/protocol";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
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

function resolveApprovalStatusVariant(status: string): "ok" | "destructive" {
  if (status === "approved") return "ok";
  return "destructive";
}

export function ApprovalBlockCard({
  block,
  approvalId,
  t,
  onOpenApproval,
}: {
  block: StreamBlock;
  approvalId: string;
  t: TranslateFn;
  onOpenApproval: (approvalId: string) => void;
}) {
  const status = useSlice((s) => s.approvalsById[approvalId]?.status) ?? "pending";
  const isResolved = status !== "pending";
  const statusVariant = resolveApprovalStatusVariant(status);

  return (
    <div className="w-full min-w-0 max-w-full rounded-xl border border-primary/45 bg-accent/55 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="size-4 text-primary" />
          <span className="font-sans text-sm font-semibold text-foreground">
            {block.title ?? t("approval.blockDefaultTitle")}
          </span>
        </div>
        {isResolved ? (
          <Badge variant={statusVariant}>
            {status === "approved" ? t("approval.approved") : t("approval.rejected")}
          </Badge>
        ) : (
          <Button size="sm" onClick={() => onOpenApproval(approvalId)}>
            {t("approval.review")}
          </Button>
        )}
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{block.content}</p>
    </div>
  );
}

function AssistantBody({
  content,
  isStreaming,
  t,
}: {
  content: string;
  isStreaming: boolean;
  t: TranslateFn;
}) {
  if (content) return <MarkdownContent content={content} />;
  if (isStreaming) {
    return (
      <div className="flex items-center gap-2 py-0.5 text-[13px] text-muted-foreground">
        <span className="inline-flex items-center gap-1" aria-hidden="true">
          <span className="size-1.5 animate-pulse rounded-full bg-primary/75" />
          <span className="size-1.5 animate-pulse rounded-full bg-primary/50 [animation-delay:150ms]" />
          <span className="size-1.5 animate-pulse rounded-full bg-primary/30 [animation-delay:300ms]" />
        </span>
        <span>{t("stream.thinkingIndicator")}</span>
      </div>
    );
  }
  return null;
}

export function AssistantMessageBlock({
  block,
  t,
  onQuote,
  onOpenSideChat,
}: {
  block: StreamBlock;
  t: TranslateFn;
  onQuote: () => void;
  onOpenSideChat: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const modelLabel = block.meta?.model ?? block.cli ?? "Solir";
  const isStreaming = Boolean(block.streaming);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(block.content);
    setCopied(true);
  };

  return (
    <article className="group w-full min-w-0 max-w-full space-y-2 py-1">
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/75 px-2.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
          {isStreaming ? (
            <span className="size-1.5 animate-pulse rounded-full bg-primary" aria-hidden="true" />
          ) : null}
          <span>{modelLabel}</span>
        </span>
      </div>

      <AssistantBody content={block.content} isStreaming={isStreaming} t={t} />

      {!isStreaming && block.content ? (
        <div className="flex items-center gap-3 pt-0.5 text-[11.5px] text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100">
          <button
            type="button"
            onClick={handleCopy}
            onMouseLeave={() => setCopied(false)}
            className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
          >
            {copied ? <Check className="size-3 text-[var(--ok)]" /> : <Copy className="size-3" />}
            <span>{copied ? t("stream.copied") : t("stream.copy")}</span>
          </button>
          <button
            type="button"
            onClick={onQuote}
            className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
          >
            <Quote className="size-3" />
            <span>{t("stream.quote")}</span>
          </button>
          <button
            type="button"
            onClick={onOpenSideChat}
            className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
          >
            <MessageSquarePlus className="size-3" />
            <span>{t("stream.sideChatFollowup")}</span>
          </button>
        </div>
      ) : null}
    </article>
  );
}

function ToolStatusIcon({ isRunning, isError }: { isRunning: boolean; isError: boolean }) {
  if (isRunning) return <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />;
  if (isError) return <XCircle className="size-3.5 shrink-0 text-destructive" />;
  return <Terminal className="size-3.5 shrink-0 text-[var(--ok)]" />;
}

function resolveToolVerb(isError: boolean, t: TranslateFn): string {
  if (isError) return t("stream.toolFailed");
  return t("stream.toolDone");
}

function resolveToolLabel(
  block: StreamBlock,
  isRunning: boolean,
  isError: boolean,
  t: TranslateFn
): string {
  const name = block.meta?.command ?? block.title ?? t("stream.toolCall");
  if (isRunning) return `${t("stream.toolRunning")} ${name}`;
  return `${resolveToolVerb(isError, t)} ${name}`;
}

function ToolDetailSection({ label, text }: { label?: string; text: string }) {
  return (
    <div className="w-full min-w-0 max-w-full overflow-hidden rounded-lg border border-border/80 bg-card/85">
      {label ? (
        <div className="border-b border-border/60 bg-secondary/45 px-2.5 py-1 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
          {label}
        </div>
      ) : null}
      <pre className="solir-thin-scroll m-0 max-h-56 w-full max-w-full overflow-x-hidden overflow-y-auto px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/95">
        {text}
      </pre>
    </div>
  );
}

function ToolDetailBody({ content, t }: { content: string; t: TranslateFn }) {
  const formatted = formatToolContent(content);
  if (formatted.raw) {
    return (
      <div className="mt-2 w-full min-w-0 max-w-full space-y-2">
        <ToolDetailSection text={formatted.raw} />
      </div>
    );
  }
  const showLabels = Boolean(formatted.args && formatted.output);
  return (
    <div className="mt-2 w-full min-w-0 max-w-full space-y-2">
      {formatted.args ? (
        <ToolDetailSection
          label={showLabels ? t("stream.toolArgs") : undefined}
          text={formatted.args}
        />
      ) : null}
      {formatted.output ? (
        <ToolDetailSection
          label={showLabels ? t("stream.toolOutput") : undefined}
          text={formatted.output}
        />
      ) : null}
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

function ToolChevronIcon({ collapsed }: { collapsed: boolean }) {
  if (collapsed) return <ChevronRight className="size-3.5" />;
  return <ChevronDown className="size-3.5" />;
}

export function ToolCallStepBlock({
  block,
  t,
  onToggleCollapse,
}: {
  block: StreamBlock;
  t: TranslateFn;
  onToggleCollapse: () => void;
}) {
  const isError = block.meta?.status === "rejected" || Boolean(block.meta?.isError);
  const isRunning = Boolean(block.streaming);
  const label = resolveToolLabel(block, isRunning, isError, t);
  const content = block.content;
  const expanded = !block.collapsed && Boolean(content);
  const durationMs = block.meta?.durationMs;

  return (
    <div className={resolveToolCardClass(isError, expanded)}>
      <button
        type="button"
        onClick={onToggleCollapse}
        className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 text-left text-xs"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <ToolStatusIcon isRunning={isRunning} isError={isError} />
          <span className="truncate font-mono text-[12px] text-foreground/90">{label}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground">
          {durationMs !== undefined ? <Badge variant="ok">{durationMs}ms</Badge> : null}
          <ToolChevronIcon collapsed={Boolean(block.collapsed)} />
        </span>
      </button>
      {expanded ? <ToolDetailBody content={content} t={t} /> : null}
    </div>
  );
}
