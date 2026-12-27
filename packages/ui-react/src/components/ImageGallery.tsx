import { attachmentLimits } from "@solir/stave";
import { useRef, useState, type KeyboardEvent } from "react";
import { GalleryHeader, GalleryFooter } from "./ImageGalleryTools";
import type { ImageMark } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { usePicture } from "../primitives/usePicture";
import { imageZoom, annotatedImage, type GalleryImage } from "../lib/imageMarkup";
import { Button } from "./ui/button";
import { Dialog, DialogContent } from "./ui/dialog";
import { ImageCanvas } from "./ImageCanvas";
import { ImageNotes } from "./ImageNotes";

type Selection = {
  readonly items: readonly GalleryImage[];
  readonly start: string;
  readonly close: () => void;
  readonly annotate?: boolean;
};
export function ImageGallery({ start, items, close, annotate }: Selection) {
  const [path, choose] = useState(start);
  const index = items.findIndex((i) => i.path === path);
  const view = useSlice((s) => s.sessionViewKey);
  const [owner] = useState(view);
  const item = items[index];
  if (!item || owner !== view) return null;
  function move(by: number) {
    const next = items[(index + items.length + by) % items.length];
    if (next) choose(next.path);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Frame
        key={path}
        item={item}
        next={move}
        index={index}
        total={items.length}
        close={close}
        annotate={annotate}
      />
    </Dialog>
  );
}
type FrameProps = {
  readonly item: GalleryImage;
  readonly next: (by: number) => void;
  readonly index: number;
  readonly total: number;
  readonly close: () => void;
  readonly annotate?: boolean;
};
function Frame({ item, next, index, total, close, annotate }: FrameProps) {
  const { t } = useI18n();
  const data = usePicture(item);
  const [zoom, scale] = useState(100);
  const [edit, toggle] = useState(Boolean(annotate));
  const image = useRef<HTMLImageElement>(null);
  const [marks, update] = useState<readonly ImageMark[]>(data.saved?.marks ?? []);
  const [selected, select] = useState(-1);
  const [error, report] = useState("");
  const [broken, fail] = useState(false);
  const draft = useAnnotationSave(item, close);
  const url = imageSource(data, edit, broken);
  const change = (by: number) =>
    scale((value) => Math.min(imageZoom.maximum, Math.max(imageZoom.minimum, value + by)));
  function add(mark: ImageMark) {
    if (marks.length >= attachmentLimits.marks) return report(t("media.max"));
    update([...marks, mark]);
    select(marks.length);
    report("");
  }
  const key = galleryKeys(edit, next, change, zoom);
  function cancel() {
    if (annotate) return close();
    toggle(false);
    report("");
    update(data.saved?.marks ?? []);
    select(-1);
  }
  const disabled = !url || incomplete(marks);
  return (
    <DialogContent
      onKeyDown={key}
      onEscapeKeyDown={(e) => {
        if (!edit) return;
        e.preventDefault();
        cancel();
      }}
      className="grid h-[min(85dvh,920px)] max-w-[min(92vw,1280px)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0"
    >
      <GalleryHeader {...{ item, edit, next, index, total }} />
      <div className="flex min-h-0 flex-col border-y border-border sm:flex-row">
        {url && (
          <ImageCanvas
            name={item.name}
            image={image}
            url={url}
            zoom={zoom}
            edit={edit}
            marks={marks}
            selected={selected}
            add={add}
            select={select}
            fail={() => fail(true)}
          />
        )}
        {!url && (
          <PictureStatus
            failed={broken || data.failed}
            retry={() => {
              fail(false);
              data.retry();
            }}
          />
        )}
        {edit && <ImageNotes marks={marks} selected={selected} select={select} update={update} />}
      </div>
      <GalleryFooter
        {...{
          item,
          edit,
          zoom,
          change,
          url: data.url,
          error,
          disabled,
          toggle: () => toggle(true),
          cancel,
          save: () => void draft(image.current, marks).catch(() => report(t("media.saveError"))),
        }}
      />
    </DialogContent>
  );
}
function useAnnotationSave(item: GalleryImage, done: () => void) {
  const dispatch = useDispatch();
  const view = useSlice((s) => s.sessionViewKey);
  const revision = useSlice((s) => s.composerDraftNonce);
  const [owner] = useState({ viewKey: view, nonce: revision });
  return async (img: HTMLImageElement | null, marks: readonly ImageMark[]) => {
    if (!img?.complete || !img.naturalWidth) throw new Error("Image unavailable");
    const rendered = annotatedImage(img, marks);
    await dispatch({
      kind: "composer.markup",
      ...owner,
      ...(!item.sessionId && { path: item.path }),
      name: item.name,
      source: img.src,
      rendered,
      marks,
    });
    done();
  };
}

export function PictureStatus({
  failed,
  retry,
}: {
  readonly failed: boolean;
  readonly retry: () => void;
}) {
  const { t } = useI18n();
  if (!failed)
    return (
      <output className="m-auto p-3 text-xs text-muted-foreground">{t("media.loading")}</output>
    );
  return (
    <div className="m-auto flex items-center gap-2 p-3 text-xs text-muted-foreground">
      <span role="alert">{t("media.failed")}</span>
      <Button size="sm" variant="outline" type="button" onClick={retry}>
        {t("media.retry")}
      </Button>
    </div>
  );
}
function galleryKeys(
  edit: boolean,
  next: (by: number) => void,
  change: (by: number) => void,
  zoom: number
) {
  return (e: KeyboardEvent) => {
    e.stopPropagation();
    if (edit) return;
    if (e.key === "ArrowLeft") next(-1);
    if (e.key === "ArrowRight") next(1);
    if (e.key === "+" || e.key === "=") change(25);
    if (e.key === "-") change(-25);
    if (e.key === "0") change(100 - zoom);
  };
}
function incomplete(marks: readonly ImageMark[]) {
  return marks.some((mark) => !mark.text.trim());
}
function imageSource(data: ReturnType<typeof usePicture>, edit: boolean, broken: boolean) {
  if (broken) return undefined;
  if (edit && data.saved) return data.saved.source;
  return data.url;
}
