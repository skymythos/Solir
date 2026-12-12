import type { ReactNode } from "react";
import type { StreamBlock, StreamBlockKind, TurnForkWorktreeMode } from "@solir/protocol";
import type { StaveState } from "@solir/stave";
import { Brain, ChevronDown, ChevronRight, FileDiff, Info, PackageCheck } from "lucide-react";
import { useI18n } from "../i18n";
import { buildQuoteExcerpt } from "../lib/quoteFormatting";
import { useBlock, useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { A2uiSurfaceBlock } from "./a2ui/A2uiSurfaceBlock";
import {
  ApprovalBlockCard,
  AssistantMessageBlock,
  ToolCallStepBlock,
  type TranslateFn,
} from "./StreamBlockCards";
import { InlineTextWithThreads } from "./ThreadShortcutButton";
import { UserMessageBubble } from "./UserMessageBubble";
import { setProjectOverviewSection } from "./workspace/projectViewMode";

function resolveBlockSourceLabel(block: StreamBlock, t: TranslateFn): string {
  if (block.role === "user") return t("composer.quoteYou");
  return block.meta?.model ?? block.cli ?? "Solir";
}

function resolveQuoteRole(role: StreamBlock["role"]): "user" | "assistant" {
  if (role === "user") return "user";
  return "assistant";
}

function resolveForkUpToSeq(state: StaveState, block: StreamBlock): number {
  const ids = state.blockIdsBySession[block.sessionId];
  const lastSeq = state.lastSeqBySession[block.sessionId] ?? 0;
  if (!ids || ids.length === 0) return lastSeq;
  const idx = ids.indexOf(block.id);
  if (idx < 0) return lastSeq;
  if (idx === ids.length - 1 && lastSeq > 0) return lastSeq;
  return idx + 1;
}

type BlockRenderArgs = {
  block: StreamBlock;
  t: TranslateFn;
  onToggleCollapse: () => void;
  onOpenApproval: (approvalId: string) => void;
  onQuote: () => void;
  onOpenSideChat: () => void;
  onFork: (mode: TurnForkWorktreeMode) => void;
};

function ArtifactBlockCard({ block, t }: { readonly block: StreamBlock; readonly t: TranslateFn }) {
  const dispatch = useDispatch();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const filePath = block.meta?.filePath;
  const label = filePath ?? block.meta?.attachmentUri ?? "solir://artifact";

  if (!activeProjectId || !filePath) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
        <span className="inline-flex items-center gap-2 font-medium text-foreground">
          <PackageCheck className="size-4 text-[var(--ok)]" />
          {block.title ?? t("stream.artifact")}
        </span>
        <span className="font-mono text-[11px] text-muted-foreground">{label}</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        setProjectOverviewSection("artifacts");
        void dispatch({ kind: "project.loadArtifacts", projectId: activeProjectId });
        void dispatch({ kind: "project.readArtifact", projectId: activeProjectId, path: filePath });
      }}
      className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2.5 text-left text-xs transition-colors hover:border-border-strong hover:bg-card/90"
    >
      <span className="inline-flex items-center gap-2 font-medium text-foreground">
        <PackageCheck className="size-4 text-[var(--ok)]" />
        {block.title ?? t("stream.artifact")}
      </span>
      <span className="font-mono text-[11px] text-muted-foreground">{label}</span>
    </button>
  );
}

const BLOCK_RENDERERS: Record<StreamBlockKind, (args: BlockRenderArgs) => ReactNode> = {
  text: ({ block, t, onQuote, onOpenSideChat, onFork }) => {
    if (block.role === "user") {
      return <UserMessageBubble block={block} t={t} onQuote={onQuote} />;
    }
    return (
      <AssistantMessageBlock
        block={block}
        t={t}
        onQuote={onQuote}
        onOpenSideChat={onOpenSideChat}
        onFork={onFork}
      />
    );
  },

  thinking: ({ block, t, onToggleCollapse }) => (
    <div className="w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-border bg-secondary/45 px-3 py-2">
      <button
        type="button"
        onClick={onToggleCollapse}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <span className="inline-flex items-center gap-1.5">
          <Brain className="size-3.5 text-primary" />
          <span>{block.title ?? t("stream.reasoning")}</span>
        </span>
        {Boolean(block.collapsed) && <ChevronRight className="size-3.5" />}
        {!block.collapsed && <ChevronDown className="size-3.5" />}
      </button>
      {!block.collapsed && (
        <p className="mt-2 border-t border-border pt-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground">
          {block.content}
        </p>
      )}
    </div>
  ),

  tool_call: ({ block, t, onToggleCollapse }) => (
    <ToolCallStepBlock block={block} t={t} onToggleCollapse={onToggleCollapse} />
  ),

  diff: ({ block }) => (
    <div className="w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border bg-secondary/60 px-3 py-1.5 text-xs">
        <span className="inline-flex items-center gap-1.5 font-mono text-foreground">
          <FileDiff className="size-3.5 text-primary" />
          {block.meta?.filePath ?? block.title ?? "diff"}
        </span>
        <span className="font-mono text-[11px]">
          <span className="text-[var(--ok)]">+{block.meta?.added ?? 0}</span>{" "}
          <span className="text-destructive">-{block.meta?.deleted ?? 0}</span>
        </span>
      </div>
      <pre className="solir-thin-scroll overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed text-foreground">
        {block.content}
      </pre>
    </div>
  ),

  approval: ({ block, t, onOpenApproval }) => (
    <ApprovalBlockCard
      block={block}
      approvalId={block.meta?.approvalId ?? "ap-1"}
      t={t}
      onOpenApproval={onOpenApproval}
    />
  ),

  artifact: ({ block, t }) => <ArtifactBlockCard block={block} t={t} />,

  a2ui: ({ block }) => <A2uiSurfaceBlock block={block} />,

  notice: ({ block, t }) => {
    if (block.meta?.isError) {
      return (
        <div className="w-full min-w-0 max-w-full overflow-hidden rounded-lg border border-destructive/35 border-l-4 border-l-destructive bg-destructive/8 px-3.5 py-2.5 text-xs">
          <div className="font-semibold text-destructive">{t("stream.errorTitle")}</div>
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/90">
            <InlineTextWithThreads text={block.content} />
          </p>
        </div>
      );
    }
    return (
      <div className="flex w-full min-w-0 max-w-full items-start gap-2 rounded-xl border border-border bg-secondary/50 px-3 py-2 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <InlineTextWithThreads text={block.content} />
        </span>
      </div>
    );
  },
};

export function StreamBlockRow({ blockId }: { blockId: string }) {
  const block = useBlock(blockId);
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const { t } = useI18n();
  if (!block) return null;

  const render = BLOCK_RENDERERS[block.kind];
  const sourceLabel = resolveBlockSourceLabel(block, t);
  const handleQuote = () => {
    const quoteRole = resolveQuoteRole(block.role);
    const quoteText = buildQuoteExcerpt(block.content);
    if (!quoteText) return;
    void dispatch({
      kind: "composer.setQuote",
      blockId: block.id,
      role: quoteRole,
      sourceLabel,
      text: quoteText,
    });
  };
  const handleFork = (worktreeMode: TurnForkWorktreeMode) => {
    const upToSeq = resolveForkUpToSeq(graph.getState(), block);
    void dispatch({
      kind: "session.forkAtTurn",
      sessionId: block.sessionId,
      upToSeq,
      worktreeMode,
    });
  };

  return (
    <div
      className="w-full min-w-0 max-w-full"
      data-block-id={block.id}
      data-block-kind={block.kind}
      data-block-role={block.role}
      data-block-source={sourceLabel}
    >
      {render({
        block,
        t,
        onToggleCollapse: () => void dispatch({ kind: "block.toggleCollapse", blockId: block.id }),
        onOpenApproval: (approvalId) => void dispatch({ kind: "approval.openModal", approvalId }),
        onQuote: handleQuote,
        onOpenSideChat: () => void dispatch({ kind: "ui.toggleSideChat" }),
        onFork: handleFork,
      })}
    </div>
  );
}
