import { useState, type ReactNode } from "react";
import type { ConversationDetailMode, StreamBlock, StreamBlockKind } from "@solir/protocol";
import { PackageCheck } from "lucide-react";
import { useI18n } from "../../i18n";
import { buildQuoteExcerpt, messageExcerpt } from "../../lib/quoteFormatting";
import { useBlock, useDispatch, useSlice } from "../../primitives/StaveContext";
import { A2uiSurfaceBlock } from "../a2ui/A2uiSurfaceBlock";
import { RevertCheckpointDialog } from "../dialogs/RevertCheckpointDialog";
import { FileChangeDiffCard } from "../FileChangeDiffCard";
import { ApprovalBlockCard, AssistantMessageBlock, type TranslateFn } from "../StreamBlockCards";
import { AppResourceCard } from "../AppResource";
import { GeneratedImageCard } from "../GeneratedImageCard";
import { TerminalToolCard } from "../TerminalToolCard";
import { ThinkingCard } from "../ThinkingCard";
import { NoticeBlockCard } from "../NoticeBlockCard";
import { FailedMessage } from "../FailedMessage";
import { ToolActivityCard } from "../ToolActivityCard";
import { UserMessageBubble } from "../UserMessageBubble";

import { AnswerSources, answerTurn } from "./ConversationResources";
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
  inActivity: boolean;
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
    if (block.meta?.isError) return <FailedMessage block={block} t={t} />;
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

  tool_call: ({ block, detailMode, inActivity }) => {
    const kind = block.meta?.toolKind;
    if (kind === "mcp_app") return <AppResourceCard block={block} />;
    if (kind === "image_generation") return <GeneratedImageCard block={block} />;
    if (block.streaming && block.meta?.toolStatus === "proposed")
      return <FileChangeDiffCard block={block} detailMode={detailMode} />;
    if (kind === "web_search" || kind === "mcp") return <ToolActivityCard block={block} />;
    return <TerminalToolCard inActivity={inActivity} block={block} detailMode={detailMode} />;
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
  inActivity = false,
}: {
  readonly blockId: string;
  readonly inActivity?: boolean;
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
  const pendingApproval = useSlice((s) => {
    if (block?.kind !== "approval" || !block.meta?.approvalId) return false;
    return s.approvalsById[block.meta.approvalId]?.status === "pending";
  });
  const [revertOpen, setRevertOpen] = useState(false);
  if (!block || pendingApproval) return null;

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
        inActivity,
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
