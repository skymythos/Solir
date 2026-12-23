import type { StreamBlock } from "@solir/protocol";
import { useRef, type ChangeEvent } from "react";
import { Image, Paperclip, X } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { isImageFilename, uploadComposerFiles } from "./composerPaste";
function extractBasename(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] ?? path;
}

function AttachmentThumb({ path, name }: { readonly path: string; readonly name: string }) {
  const preview = useSlice((s) => s.composerPreviews.get(path));
  if (preview) {
    return (
      <img
        src={preview}
        alt={name}
        className="size-4 shrink-0 rounded-[4px] object-cover ring-1 ring-border/70"
      />
    );
  }
  if (isImageFilename(name)) {
    return <Image className="size-3 shrink-0 text-primary" aria-hidden="true" />;
  }
  return <Paperclip className="size-3 shrink-0 text-primary" aria-hidden="true" />;
}

export function SentAttachments({ meta }: { readonly meta: StreamBlock["meta"] }) {
  const { t } = useI18n();
  if (!meta?.attachments?.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {meta.attachments.map((path, index) => {
        let name = meta.attachmentNames?.[index];
        if (!name && !path.startsWith("solir://")) name = extractBasename(path);
        if (!name) name = t("composer.savedAttachment", { index: index + 1 });
        return (
          <span
            key={index}
            title={name}
            className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/80 bg-card/75 px-2 py-0.5 text-xs text-foreground"
          >
            <AttachmentThumb path={path} name={name} />
            <bdi className="max-w-[180px] truncate">{name}</bdi>
          </span>
        );
      })}
    </div>
  );
}

export function AttachmentPills() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const attachments = useSlice((s) => s.composerAttachments);
  if (attachments.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 pb-1">
      {attachments.map((item) => {
        const name = extractBasename(item);
        return (
          <span
            key={item}
            title={name}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/75 py-0.5 pr-2 pl-1.5 font-mono text-[11px] text-foreground"
          >
            <AttachmentThumb path={item} name={name} />
            <span className="max-w-[180px] truncate">{name}</span>
            <button
              type="button"
              aria-label={t("common.removeItem", { name })}
              title={t("common.removeItem", { name })}
              onClick={() => {
                void dispatch({ kind: "composer.removeAttachment", path: item });
              }}
              className="cursor-pointer rounded-full p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-2.5" />
            </button>
          </span>
        );
      })}
    </div>
  );
}

export function AttachmentUploadButton() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const viewKey = useSlice((s) => s.sessionViewKey);

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list) return;
    void uploadComposerFiles(Array.from(list), dispatch, viewKey, (file) => file.name);
    e.target.value = "";
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        aria-label={t("composer.attachTooltip")}
        onChange={handleChange}
      />
      <button
        type="button"
        aria-label={t("composer.attachTooltip")}
        title={t("composer.attachTooltip")}
        onClick={() => inputRef.current?.click()}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-[13px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
      >
        <Paperclip className="size-4" />
        {t("composer.attachTooltip")}
      </button>
    </>
  );
}
