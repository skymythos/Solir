import { ImageDownload } from "./ImageDownload";
import type { StreamBlock } from "@solir/protocol";
import { ImagePlus, RefreshCcw, ScanLine } from "lucide-react";
import { supportsAgentFeature } from "@solir/stave";
import { useState } from "react";
import { useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { usePicture } from "../primitives/usePicture";
import { useI18n } from "../i18n";
import type { GalleryImage } from "../lib/imageMarkup";
import { ImageGallery, PictureStatus } from "./ImageGallery";
import { Button } from "./ui/button";

const imageSuffixLength = 8;

export function ImageMenuEntry({ close }: { readonly close: () => void }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const draft = useSlice((s) => s.composerDraft);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const supported = useSlice((s) => supportsAgentFeature(s, "imageGeneration"));
  if (!supported) return null;
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-lg p-2 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground"
      onClick={() => {
        void dispatch({ kind: "composer.edit", viewKey, text: t("media.prompt") + draft });
        close();
      }}
    >
      <ImagePlus className="size-4" />
      {t("media.generate")}
    </button>
  );
}
export function GeneratedImageCard({ block }: { readonly block: StreamBlock }) {
  const { t } = useI18n();
  if (block.streaming)
    return (
      <output className="flex animate-pulse items-center gap-2 py-2 text-xs text-muted-foreground">
        <ImagePlus className="size-4" />
        {t("media.generating")}
      </output>
    );
  const path = block.meta?.attachmentUri;
  if (!path || block.meta?.isError)
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {t("media.unavailable")}
        <Regenerate block={block} />
      </div>
    );
  return (
    <ImageResult
      block={block}
      item={{
        path,
        sessionId: block.sessionId,
        name: "image-" + block.id.slice(-imageSuffixLength) + ".png",
      }}
    />
  );
}
function Regenerate({ block }: { readonly block: StreamBlock }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const draft = useSlice((s) => s.composerDraft);
  const supported = useSlice(
    (s) => s.activeSessionId === block.sessionId && supportsAgentFeature(s, "imageGeneration")
  );
  const description = useSlice((s) => {
    if (!block.meta?.isError && block.content) return block.content;
    const ids = s.blockIdsBySession[block.sessionId];
    if (!ids || !block.meta?.turnId) return "";
    const prompt = ids
      .map((id) => s.blocksById[id])
      .find((b) => b?.role === "user" && b.meta?.turnId === block.meta?.turnId);
    return prompt?.content ?? "";
  });
  if (!supported) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => {
        void dispatch({
          kind: "composer.edit",
          viewKey,
          text: [draft, t("media.prompt") + description].filter(Boolean).join("\n\n"),
        });
      }}
    >
      <RefreshCcw />
      {t("media.again")}
    </Button>
  );
}
function ImageResult({
  block,
  item,
}: {
  readonly block: StreamBlock;
  readonly item: GalleryImage;
}) {
  const { t } = useI18n();
  const { url, failed, retry } = usePicture(item);
  const [broken, fail] = useState(false);
  const store = useStaveGraph();
  const [gallery, open] = useState<{ items: GalleryImage[]; annotate: boolean }>();
  function show(annotate: boolean) {
    const state = store.getState();
    const items = new Map<string, GalleryImage>();
    for (const id of state.blockIdsBySession[block.sessionId] ?? []) {
      const meta = state.blocksById[id]?.meta;
      const path = meta?.attachmentUri;
      if (path && meta.toolKind === "image_generation")
        items.set(path, {
          path,
          name: "image-" + id.slice(-imageSuffixLength) + ".png",
          sessionId: block.sessionId,
        });
    }
    items.set(item.path, item);
    open({ items: [...items.values()], annotate });
  }
  if (!url || broken)
    return (
      <PictureStatus
        failed={broken || failed}
        retry={() => {
          fail(false);
          retry();
        }}
      />
    );
  return (
    <figure className="flex max-w-lg flex-col gap-1.5 py-2">
      <button
        type="button"
        onClick={() => show(false)}
        className="overflow-hidden rounded-2xl border border-border bg-muted/50"
      >
        <img
          className="mx-auto max-h-96 object-contain"
          src={url}
          alt={t("media.generated")}
          onError={() => fail(true)}
        />
      </button>
      <figcaption className="flex flex-wrap items-center gap-1">
        <Button type="button" size="sm" variant="ghost" onClick={() => show(true)}>
          <ScanLine />
          {t("media.editImage")}
        </Button>
        <Regenerate block={block} />
        <ImageDownload name={item.name} url={url} />
      </figcaption>
      {gallery && <ImageGallery {...gallery} close={() => open(undefined)} start={item.path} />}
    </figure>
  );
}
