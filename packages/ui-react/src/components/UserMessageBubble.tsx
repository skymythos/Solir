import { useState } from "react";
import type { StreamBlock } from "@solir/protocol";
import { Check, Copy, Image, Paperclip, Pencil, Quote, RotateCcw } from "lucide-react";
import { splitLeadingQuote } from "../lib/quoteFormatting";
import type { TranslateFn } from "./StreamBlockCards";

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

function UserMessageActionsBar({
  content,
  t,
  onQuote,
  onEdit,
  onRevert,
}: {
  readonly content: string;
  readonly t: TranslateFn;
  readonly onQuote: () => void;
  readonly onEdit?: () => void;
  readonly onRevert?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  let copyLabel = t("stream.copy");
  if (copied) copyLabel = t("stream.copied");

  return (
    <div className="flex items-center gap-3 pr-1 text-[11.5px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(content);
          setCopied(true);
        }}
        onMouseLeave={() => setCopied(false)}
        className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
      >
        {copied && <Check className="size-3 text-[var(--ok)]" />}
        {!copied && <Copy className="size-3" />}
        <span>{copyLabel}</span>
      </button>
      <button
        type="button"
        onClick={onQuote}
        className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
      >
        <Quote className="size-3" />
        <span>{t("stream.quote")}</span>
      </button>
      {onEdit && (
        <button
          type="button"
          data-testid="solir-user-edit-btn"
          onClick={onEdit}
          className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
        >
          <Pencil className="size-3" />
          <span>{t("stream.editMessage")}</span>
        </button>
      )}
      {onRevert && (
        <button
          type="button"
          data-testid="solir-user-revert-btn"
          onClick={onRevert}
          className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
        >
          <RotateCcw className="size-3" />
          <span>{t("stream.revertCheckpoint")}</span>
        </button>
      )}
    </div>
  );
}

export function UserMessageBubble({
  block,
  t,
  onQuote,
  onEdit,
  onRevert,
}: {
  readonly block: StreamBlock;
  readonly t: TranslateFn;
  readonly onQuote: () => void;
  readonly onEdit?: () => void;
  readonly onRevert?: () => void;
}) {
  const attachments = block.meta?.attachments ?? [];
  const { quoteLines, body } = splitLeadingQuote(block.content);

  return (
    <div className="group flex flex-col items-end gap-1">
      <div className="max-w-[85%] space-y-2 rounded-2xl border border-border bg-secondary px-4 py-2.5 text-[14px] leading-relaxed text-foreground sm:max-w-[74%]">
        {attachments.length > 0 && (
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
        )}
        {quoteLines.length > 0 && (
          <blockquote className="m-0 space-y-0.5 rounded-lg border-l-2 border-primary/70 bg-background/55 px-2.5 py-1.5 text-[12.5px] leading-snug text-muted-foreground">
            {quoteLines.map((line, idx) => (
              <p key={idx} className="m-0 whitespace-pre-wrap">
                {line}
              </p>
            ))}
          </blockquote>
        )}
        <p className="m-0 whitespace-pre-wrap">{body}</p>
      </div>
      {block.content.trim().length > 0 && (
        <UserMessageActionsBar
          content={block.content}
          t={t}
          onQuote={onQuote}
          onEdit={onEdit}
          onRevert={onRevert}
        />
      )}
    </div>
  );
}
