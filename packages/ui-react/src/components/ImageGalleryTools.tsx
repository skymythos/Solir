import { imageZoom } from "../lib/imageMarkup";
import { ImageDownload } from "./ImageDownload";
import { ChevronLeft, ChevronRight, Minus, Plus, ScanLine } from "lucide-react";
import { useI18n } from "../i18n";
import { Button } from "./ui/button";
import { DialogTitle, DialogDescription } from "./ui/dialog";
import type { GalleryImage } from "../lib/imageMarkup";

type Info = { readonly edit: boolean; readonly item: GalleryImage };
export function GalleryHeader({
  item,
  edit,
  next,
  total,
  index,
}: Info & { readonly next: (by: number) => void; readonly total: number; readonly index: number }) {
  const { t } = useI18n();
  return (
    <header className="flex min-w-0 items-center gap-1 px-4 py-3 pr-14">
      <DialogTitle className="mr-auto min-w-0 truncate text-sm">{item.name}</DialogTitle>
      <DialogDescription className="sr-only">{t("media.gallery")}</DialogDescription>
      {total > 1 && !edit && (
        <>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("media.prev")}
            onClick={() => next(-1)}
          >
            <ChevronLeft />
          </Button>
          <span className="text-xs tabular-nums">
            {index + 1} / {total}
          </span>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("media.next")}
            onClick={() => next(1)}
          >
            <ChevronRight />
          </Button>
        </>
      )}
    </header>
  );
}
type ZoomProps = Info & {
  readonly zoom: number;
  readonly change: (by: number) => void;
  readonly url?: string;
};
function GalleryZoom({ item, edit, zoom, change, url }: ZoomProps) {
  const { t } = useI18n();
  return (
    <>
      {" "}
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={t("media.zoomOut")}
        disabled={zoom <= imageZoom.minimum}
        onClick={() => change(-25)}
      >
        <Minus />
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={t("media.fit")}
        onClick={() => change(100 - zoom)}
      >
        {zoom}%
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={t("media.zoomIn")}
        disabled={zoom >= imageZoom.maximum}
        onClick={() => change(25)}
      >
        <Plus />
      </Button>
      {url && !edit && <ImageDownload name={item.name} url={url} />}
    </>
  );
}
type FooterProps = ZoomProps & {
  readonly error: string;
  readonly disabled: boolean;
  readonly toggle: () => void;
  readonly cancel: () => void;
  readonly save: () => void;
};
export function GalleryFooter(props: FooterProps) {
  const { item, edit, error, disabled, toggle, cancel, save } = props;
  const { t } = useI18n();
  return (
    <footer className="flex flex-wrap items-center gap-1 p-3">
      <GalleryZoom {...props} />{" "}
      {error && (
        <p role="alert" className="min-w-20 flex-1 px-2 text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="ml-auto flex gap-1">
        {!edit && (
          <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={toggle}>
            <ScanLine />
            {t("media.edit")}
          </Button>
        )}
        {edit && (
          <>
            <Button type="button" size="sm" variant="ghost" onClick={cancel}>
              {t("media.cancel")}
            </Button>
            <Button type="button" size="sm" disabled={disabled} onClick={save}>
              {(item.sessionId && t("media.add")) || t("media.save")}
            </Button>
          </>
        )}
      </div>
    </footer>
  );
}
