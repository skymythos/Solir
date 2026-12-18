import { useState, type ReactNode } from "react";
import type {
  ConversationDetailMode,
  StreamBlock,
  StreamBlockKind,
  TurnForkWorktreeMode,
} from "@solir/protocol";
import type { StaveState } from "@solir/stave";
import { Info, PackageCheck } from "lucide-react";
import { useI18n } from "../i18n";
import { buildQuoteExcerpt } from "../lib/quoteFormatting";
import { useBlock, useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { A2uiSurfaceBlock } from "./a2ui/A2uiSurfaceBlock";
import { RevertCheckpointDialog } from "./dialogs/RevertCheckpointDialog";
import { FileChangeDiffCard } from "./FileChangeDiffCard";
import { ApprovalBlockCard, AssistantMessageBlock, type TranslateFn } from "./StreamBlockCards";
import { TerminalToolCard } from "./TerminalToolCard";
import { ThinkingCard } from "./ThinkingCard";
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

function hasUserRevertTarget(block: StreamBlock): boolean {
  if (block.role !== "user" || block.kind !== "text") return false;
  if (block.meta?.checkpointId) return true;
  return Boolean(block.meta?.eventSeq && block.meta.eventSeq > 0);
}

type BlockRenderArgs = {
  block: StreamBlock;
  detailMode: ConversationDetailMode;
  t: TranslateFn;
  onOpenApproval: (approvalId: string) => void;
  onQuote: () => void;
  onEdit: () => void;
  onOpenSideChat: () => void;
  onFork: (mode: TurnForkWorktreeMode) => void;
  onRevert?: () => void;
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

function NoticeBlockCard({ block, t }: { readonly block: StreamBlock; readonly t: TranslateFn }) {
  if (block.meta?.toolKind === "compaction") {
    return (
      <div
        data-testid={`solir-compaction-divider-${block.id}`}
        className="flex w-full items-center gap-3 py-1 text-[11.5px] text-muted-foreground"
      >
        <span className="h-px flex-1 bg-border/75" aria-hidden="true" />
        <span className="shrink-0 font-medium">{block.title ?? t("stream.compactedTitle")}</span>
        <span className="h-px flex-1 bg-border/75" aria-hidden="true" />
      </div>
    );
  }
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
      <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
        <InlineTextWithThreads text={block.content} />
      </span>
    </div>
  );
}

const BLOCK_RENDERERS: Record<StreamBlockKind, (args: BlockRenderArgs) => ReactNode> = {
  text: ({ block, t, onQuote, onEdit, onOpenSideChat, onFork, onRevert }) => {
    if (block.role === "user") {
      return (
        <UserMessageBubble
          block={block}
          t={t}
          onQuote={onQuote}
          onEdit={onEdit}
          onRevert={onRevert}
        />
      );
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

  thinking: ({ block }) => <ThinkingCard block={block} />,

  tool_call: ({ block, detailMode }) => <TerminalToolCard block={block} detailMode={detailMode} />,

  diff: ({ block, detailMode }) => <FileChangeDiffCard block={block} detailMode={detailMode} />,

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

  notice: ({ block, t }) => <NoticeBlockCard block={block} t={t} />,
};

export function StreamBlockRow({
  blockId,
  detailMode: explicitDetailMode,
}: {
  readonly blockId: string;
  readonly detailMode?: ConversationDetailMode;
}) {
  const block = useBlock(blockId);
  const storeDetailMode = useSlice((s) => s.conversationDetailMode);
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const { t } = useI18n();
  const [revertOpen, setRevertOpen] = useState(false);
  if (!block) return null;

  const detailMode = explicitDetailMode ?? storeDetailMode;
  const render = BLOCK_RENDERERS[block.kind];
  const sourceLabel = resolveBlockSourceLabel(block, t);
  const hasRevertTarget = hasUserRevertTarget(block);
  let onRevert: (() => void) | undefined;
  if (hasRevertTarget) {
    onRevert = () => setRevertOpen(true);
  }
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
  const handleOpenSideChat = () => {
    const quoteText = buildQuoteExcerpt(block.content);
    if (quoteText) {
      void dispatch({
        kind: "composer.setQuote",
        blockId: block.id,
        role: resolveQuoteRole(block.role),
        sourceLabel,
        text: quoteText,
      });
    }
    void dispatch({ kind: "ui.toggleSideChat" });
  };
  const handleEdit = () => {
    const trimmed = block.content.trim();
    if (!trimmed) return;
    void dispatch({ kind: "composer.seedDraft", text: trimmed });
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
        detailMode,
        t,
        onOpenApproval: (approvalId) => void dispatch({ kind: "approval.openModal", approvalId }),
        onQuote: handleQuote,
        onEdit: handleEdit,
        onOpenSideChat: handleOpenSideChat,
        onFork: handleFork,
        onRevert,
      })}
      {hasRevertTarget && revertOpen && (
        <RevertCheckpointDialog open={revertOpen} block={block} onOpenChange={setRevertOpen} />
      )}
    </div>
  );
}
