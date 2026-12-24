import type { StreamBlock } from "@solir/protocol";
import { imageDelivery } from "@solir/stave";
import { ImageGallery } from "./ImageGallery";
import { useRef, useState, type ChangeEvent } from "react";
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

export function SentAttachments({
  meta,
  sessionId,
}: {
  readonly meta: StreamBlock["meta"];
  readonly sessionId: string;
}) {
  const { t } = useI18n();
  const [open, show] = useState<string>();
  if (!meta?.attachments?.length) return null;
  const all = meta.attachments.map((path, index) => ({
    path,
    sessionId,
    name:
      meta.attachmentNames?.[index] ||
      (!path.startsWith("solir://") && extractBasename(path)) ||
      t("composer.savedAttachment", { index: index + 1 }),
  }));
  const items = all.filter((i) => i.path.startsWith("solir://") && isImageFilename(i.name));
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((item, index) => {
        const thumb = (
          <>
            <AttachmentThumb path={item.path} name={item.name} />
            <bdi className="max-w-[180px] truncate">{item.name}</bdi>
          </>
        );
        const chip =
          "inline-flex max-w-full items-center gap-1 rounded-md border border-border/80 bg-card/75 px-2 py-0.5 text-xs text-foreground";
        if (!items.includes(item))
          return (
            <span key={index} title={item.name} className={chip}>
              {thumb}
            </span>
          );
        return (
          <button
            key={index}
            type="button"
            title={item.name}
            className={chip + " hover:bg-accent"}
            onClick={() => show(item.path)}
          >
            {thumb}
          </button>
        );
      })}
      {open && <ImageGallery items={items} start={open} close={() => show(undefined)} />}
    </div>
  );
}
function DraftThumb({
  path,
  name,
  open,
}: {
  readonly path: string;
  readonly name: string;
  readonly open: () => void;
}) {
  const preview = useSlice((s) => s.composerPreviews.get(path));
  const marks = useSlice((s) => s.pendingAttachments.get(path)?.markup?.marks.length);
  const { t } = useI18n();
  const info = (
    <>
      <AttachmentThumb path={path} name={name} />
      <span className="max-w-[180px] truncate">{name}</span>
    </>
  );
  if (!preview) return <>{info}</>;
  return (
    <button
      type="button"
      onClick={open}
      aria-label={t("media.open", { name })}
      className="inline-flex min-w-0 items-center gap-1.5 hover:text-primary"
    >
      {info}
      {marks && (
        <span
          className="rounded-full bg-primary px-1 text-primary-foreground"
          title={t("media.marked", { count: marks })}
        >
          {marks}
        </span>
      )}
    </button>
  );
}
const imageHints = {
  negotiated: "agent.imageNegotiated",
  path: "agent.imagePath",
  unknown: "agent.imageUnknown",
} as const;

export function AttachmentPills() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const delivery = useSlice(imageDelivery);
  const hasImage = useSlice((s) =>
    s.composerAttachments.some(
      (path) =>
        s.composerPreviews.has(path) ||
        isImageFilename(s.pendingAttachments.get(path)?.filename ?? path)
    )
  );
  const attachments = useSlice((s) => s.composerAttachments);
  const previews = useSlice((s) => s.composerPreviews);
  const [open, show] = useState<string>();
  const items = attachments
    .filter((path) => previews.has(path))
    .map((path) => ({ path, name: extractBasename(path) }));
  if (attachments.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 pb-1">
      {open && <ImageGallery items={items} start={open} close={() => show(undefined)} />}
      {hasImage && delivery !== "native" && (
        <output className="w-full px-1 text-xs text-muted-foreground">
          {t(imageHints[delivery])}
        </output>
      )}
      {attachments.map((item) => {
        const name = extractBasename(item);
        return (
          <span
            key={item}
            title={name}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/75 py-0.5 pr-2 pl-1.5 font-mono text-[11px] text-foreground"
          >
            <DraftThumb path={item} name={name} open={() => show(item)} />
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
