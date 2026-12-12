// INV-07 Atomic Block Subscriber + INV-06 Exhaustive Record<StreamBlockKind, Renderer>
import type { ReactNode } from "react";
import type { StreamBlock, StreamBlockKind } from "@solir/protocol";
import {
  Brain,
  ChevronDown,
  ChevronRight,
  FileDiff,
  Image,
  Info,
  PackageCheck,
  Paperclip,
} from "lucide-react";
import { useI18n } from "../i18n";
import { useBlock, useDispatch, useSlice } from "../primitives/StaveContext";
import { A2uiSurfaceBlock } from "./a2ui/A2uiSurfaceBlock";
import {
  ApprovalBlockCard,
  AssistantMessageBlock,
  ToolCallStepBlock,
  type TranslateFn,
} from "./StreamBlockCards";
import { InlineTextWithThreads } from "./ThreadShortcutButton";
import { setProjectOverviewSection } from "./workspace/projectViewMode";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "heic"]);

function extractAttachmentName(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] ?? path;
}

function isImageAttachment(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_EXTS.has(name.slice(dot + 1).toLowerCase());
}

function AttachmentBadgeIcon({ name }: { readonly name: string }) {
  if (isImageAttachment(name)) {
    return <Image className="size-3 shrink-0 text-primary" aria-hidden="true" />;
  }
  return <Paperclip className="size-3 shrink-0 text-primary" aria-hidden="true" />;
}

function UserMessageBubble({ block }: { readonly block: StreamBlock }) {
  const attachments = block.meta?.attachments ?? [];
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] space-y-1.5 rounded-2xl border border-border bg-secondary px-4 py-2.5 text-[14px] leading-relaxed text-foreground sm:max-w-[74%]">
        {attachments.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {attachments.map((item) => {
              const name = extractAttachmentName(item);
              return (
                <span
                  key={item}
                  title={item}
                  className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-card/75 px-2 py-0.5 font-mono text-[11px] text-foreground"
                >
                  <AttachmentBadgeIcon name={name} />
                  <span className="max-w-[180px] truncate">{name}</span>
                </span>
              );
            })}
          </div>
        ) : null}
        <p className="m-0 whitespace-pre-wrap">{block.content}</p>
      </div>
    </div>
  );
}

type BlockRenderArgs = {
  block: StreamBlock;
  t: TranslateFn;
  onToggleCollapse: () => void;
  onOpenApproval: (approvalId: string) => void;
  onOpenSideChat: () => void;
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
  text: ({ block, t, onOpenSideChat }) => {
    if (block.role === "user") {
      return <UserMessageBubble block={block} />;
    }
    return <AssistantMessageBlock block={block} t={t} onOpenSideChat={onOpenSideChat} />;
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
        {block.collapsed ? (
          <ChevronRight className="size-3.5" />
        ) : (
          <ChevronDown className="size-3.5" />
        )}
      </button>
      {!block.collapsed ? (
        <p className="mt-2 border-t border-border pt-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground">
          {block.content}
        </p>
      ) : null}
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
  const { t } = useI18n();
  if (!block) return null;

  const render = BLOCK_RENDERERS[block.kind];
  return (
    <div
      className="w-full min-w-0 max-w-full"
      data-block-id={block.id}
      data-block-kind={block.kind}
    >
      {render({
        block,
        t,
        onToggleCollapse: () => void dispatch({ kind: "block.toggleCollapse", blockId: block.id }),
        onOpenApproval: (approvalId) => void dispatch({ kind: "approval.openModal", approvalId }),
        onOpenSideChat: () => void dispatch({ kind: "ui.toggleSideChat" }),
      })}
    </div>
  );
}
