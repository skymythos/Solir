import { browserNotes } from "../lib/browserNotes";
import { MessageActions } from "./MessageActions";
import type { StreamBlock } from "@solir/protocol";
import { CornerDownLeft, Image, Paperclip } from "lucide-react";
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
  const notes = browserNotes(body);

  return (
    <div className="group -mb-2 flex flex-col items-end gap-1">
      <div className="max-w-[84%] space-y-2 rounded-[19px] bg-foreground/[0.065] px-4 py-2.5 text-[15px] leading-[1.55] [overflow-wrap:anywhere] text-foreground @min-[620px]:max-w-[74%]">
        {block.id.startsWith("blk-steer-") && (
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <CornerDownLeft className="size-3" />
            {t("composer.steered")}
          </div>
        )}
        {!notes && attachments.length > 0 && (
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
        {notes && (
          <>
            {notes.map((note, index) => (
              <div key={index} className="flex items-start gap-2">
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full rounded-bl-[3px] bg-[#087cf0] text-xs font-medium text-white">
                  {index + 1}
                </span>
                <p className="m-0 whitespace-pre-wrap">{note}</p>
              </div>
            ))}
            <details className="text-xs text-muted-foreground">
              <summary className="w-fit cursor-pointer hover:text-foreground">
                {t("annotate.sourceBrowser")} · {t("annotate.trayTitle")} ({notes.length})
              </summary>
              <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap">{body}</pre>
            </details>
          </>
        )}
        {!notes && <PromptBody id={block.id} body={body} t={t} />}
      </div>
      {block.content.trim().length > 0 && (
        <MessageActions block={block} t={t} onQuote={onQuote} onEdit={onEdit} onRevert={onRevert} />
      )}
    </div>
  );
}

function PromptBody({
  id,
  body,
  t,
}: {
  readonly id: string;
  readonly body: string;
  readonly t: TranslateFn;
}) {
  if (!id.startsWith("blk-u-run-repair-")) return <p className="m-0 whitespace-pre-wrap">{body}</p>;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer">{t("thread.repair")}</summary>
      <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-xs">{body}</pre>
    </details>
  );
}
