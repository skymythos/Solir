import { useState, type ReactNode } from "react";
import type { ConversationDetailMode, StreamBlock, StreamBlockKind } from "@solir/protocol";
import { GitMerge, Info, PackageCheck } from "lucide-react";
import { useI18n } from "../i18n";
import { buildQuoteExcerpt, messageExcerpt } from "../lib/quoteFormatting";
import { useBlock, useDispatch, useSlice } from "../primitives/StaveContext";
import { A2uiSurfaceBlock } from "./a2ui/A2uiSurfaceBlock";
import { RevertCheckpointDialog } from "./dialogs/RevertCheckpointDialog";
import { FileChangeDiffCard } from "./FileChangeDiffCard";
import { ApprovalBlockCard, AssistantMessageBlock, type TranslateFn } from "./StreamBlockCards";
import { TerminalToolCard } from "./TerminalToolCard";
import { ThinkingCard } from "./ThinkingCard";
import { InlineTextWithThreads } from "./ThreadShortcutButton";
import { UserMessageBubble } from "./UserMessageBubble";

import { AnswerSources, answerTurn } from "./workbench/ConversationResources";
function canRevertMessage(block: StreamBlock) {
  if (block.role !== "user") return false;
  return Boolean(block.meta?.checkpointId) || (block.meta?.eventSeq ?? 0) > 0;
}

function resolveBlockSourceLabel(block: StreamBlock, t: TranslateFn): string {
  if (block.role === "user") return t("composer.quoteYou");
  return block.meta?.model ?? block.cli ?? "Solir";
}

function resolveQuoteRole(role: StreamBlock["role"]): "user" | "assistant" {
  if (role === "user") return "user";
  return "assistant";
}

type BlockRenderArgs = {
  block: StreamBlock;
  detailMode: ConversationDetailMode;
  t: TranslateFn;
  onOpenApproval: (approvalId: string) => void;
  onQuote: () => void;
  onEdit: () => void;
  onOpenSideChat: () => void;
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
        void dispatch({ kind: "nav.openProjectOverview", section: "artifacts" });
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

function MergeReceipt({ block, t }: { readonly block: StreamBlock; readonly t: TranslateFn }) {
  const [title, ...files] = block.content.split("\n");
  return (
    <div data-testid="merged-change" className="rounded-xl border px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <GitMerge className="size-4 text-emerald-500" aria-hidden="true" />
        {files.length > 0 && t("thread.merged")}
        <code className="truncate">{title}</code>
      </div>
      {files.length > 0 && (
        <div className="mt-1 max-h-32 overflow-auto break-all whitespace-pre-wrap font-mono text-muted-foreground">
          {files.join("\n")}
        </div>
      )}
    </div>
  );
}

function CompactionDivider({ block, t }: { readonly block: StreamBlock; readonly t: TranslateFn }) {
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

function NoticeBlockCard({ block, t }: { readonly block: StreamBlock; readonly t: TranslateFn }) {
  if (block.id.startsWith("blk-notice-merged-")) return <MergeReceipt block={block} t={t} />;
  if (block.id.startsWith("blk-notice-no-check-"))
    return <p className="text-xs text-muted-foreground">{t("thread.noCheck")}</p>;
  if (block.meta?.toolKind === "compaction") return <CompactionDivider block={block} t={t} />;
  if (block.id.startsWith("blk-notice-fail-") && block.meta?.isError) {
    const [summary, ...lines] = block.content.split("\n");
    return (
      <details className="min-w-0 rounded-lg border border-destructive/30 px-3 py-2 text-xs">
        <summary className="cursor-pointer text-destructive">
          {t("thread.testFailure")} · {summary}
        </summary>
        <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all text-muted-foreground">
          {lines.join("\n")}
        </pre>
      </details>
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
  text: ({ block, t, onQuote, onEdit, onOpenSideChat, onRevert }) => {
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
      />
    );
  },

  thinking: ({ block }) => <ThinkingCard block={block} />,

  tool_call: ({ block, detailMode }) => {
    if (block.streaming && block.meta?.toolStatus === "proposed")
      return <FileChangeDiffCard block={block} detailMode={detailMode} />;
    return <TerminalToolCard block={block} detailMode={detailMode} />;
  },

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
  const local = useSlice((s) => {
    const row = s.sessions.find((x) => x.id === block?.sessionId);
    return Boolean(row?.revision && !row.sshHostId && row.executionEnv !== "remote");
  });
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [revertOpen, setRevertOpen] = useState(false);
  if (!block) return null;

  const detailMode = explicitDetailMode ?? storeDetailMode;
  const turnId = answerTurn(block);
  const render = BLOCK_RENDERERS[block.kind];
  const sourceLabel = resolveBlockSourceLabel(block, t);
  let onRevert: (() => void) | undefined;
  if (canRevertMessage(block)) {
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
    void dispatch({
      kind: "sidechat.open",
      blockId: block.id,
      quote: messageExcerpt(block.content),
    });
  };
  const handleEdit = () => {
    if (local && block.meta?.eventSeq && !block.id.startsWith("blk-steer-")) {
      void dispatch({ kind: "history.action", action: "edit", blockId: block.id });
      return;
    }
    const trimmed = block.content.trim();
    if (!trimmed) return;
    void dispatch({ kind: "composer.seedDraft", text: trimmed });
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
        onRevert,
      })}
      {turnId && <AnswerSources sessionId={block.sessionId} turnId={turnId} />}
      {onRevert && revertOpen && (
        <RevertCheckpointDialog open={revertOpen} block={block} onOpenChange={setRevertOpen} />
      )}
    </div>
  );
}
