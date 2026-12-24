import type { ImageMark } from "@solir/stave";
import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { markRegion, type Point } from "../lib/imageMarkup";
import { cn } from "../lib/utils";
import { useI18n } from "../i18n";
function locationOf(e: PointerEvent<HTMLElement>) {
  const bounds = e.currentTarget.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (e.clientX - bounds.left) / bounds.width)),
    y: Math.min(1, Math.max(0, (e.clientY - bounds.top) / bounds.height)),
  };
}
type Drag = { from: Point; id: number };
type Props = {
  readonly name: string;
  readonly url: string;
  readonly image: RefObject<HTMLImageElement | null>;
  readonly zoom: number;
  readonly marks: readonly ImageMark[];
  readonly selected: number;
  readonly edit: boolean;
  readonly add: (mark: ImageMark) => void;
  readonly select: (index: number) => void;
  readonly fail: () => void;
};
export function ImageCanvas({
  name,
  url,
  image,
  zoom,
  marks,
  selected,
  edit,
  add,
  select,
  fail,
}: Props) {
  const { t } = useI18n();
  const drag = useRef<Drag | null>(null);
  const [shape, show] = useState<ImageMark>();
  function finish() {
    drag.current = null;
    show(undefined);
  }
  const begin = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { from: locationOf(e), id: e.pointerId };
  };
  return (
    <div className="solir-thin-scroll flex min-h-0 min-w-0 flex-1 overflow-auto bg-muted/40 p-5">
      <div className="relative m-auto shrink-0" style={{ zoom: zoom / 100 }}>
        <img
          ref={image}
          src={url}
          alt={name}
          draggable={false}
          onError={fail}
          className={cn("block max-h-[62dvh] max-w-[78vw] select-none", edit && "sm:max-w-[54vw]")}
        />
        {edit && (
          <button
            type="button"
            aria-label={t("media.addNote")}
            className="absolute inset-0 size-full cursor-crosshair touch-none"
            onPointerDown={begin}
            onPointerCancel={finish}
            onLostPointerCapture={finish}
            onClick={(e) => {
              if (e.detail === 0) add(markRegion({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }));
            }}
            onPointerMove={(e) => {
              if (drag.current?.id === e.pointerId)
                show(markRegion(drag.current.from, locationOf(e)));
            }}
            onPointerUp={(e) => {
              if (drag.current?.id !== e.pointerId) return;
              add(markRegion(drag.current.from, locationOf(e)));
              finish();
            }}
          />
        )}
        {edit &&
          [...marks, shape].map(
            (mark, index) =>
              mark && (
                <div
                  className={cn(
                    "pointer-events-none absolute",
                    mark.width > 0 && "border-2 border-blue-500 bg-blue-500/10"
                  )}
                  key={index}
                  style={{
                    left: mark.x * 100 + "%",
                    top: mark.y * 100 + "%",
                    width: mark.width * 100 + "%",
                    height: mark.height * 100 + "%",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => select(index)}
                    aria-pressed={index === selected}
                    aria-label={t("media.note", { index: index + 1 })}
                    className="pointer-events-auto absolute top-0 left-0 grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-blue-600 text-xs font-semibold text-white shadow-md ring-2 ring-white aria-pressed:ring-4"
                  >
                    {index + 1}
                  </button>
                </div>
              )
          )}
      </div>
    </div>
  );
}
