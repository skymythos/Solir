import { useRef, useState, type PointerEvent, type RefObject, type ReactNode } from "react";
import type { ToolOptions } from "@solir/stave";
import { useI18n } from "../../i18n";

const maximumTreeWidth = 520;
const minimumTreeWidth = 220;

type Drag = { pointer: number; start: number; width: number };

function treeWidth(value: number) {
  return Math.min(maximumTreeWidth, Math.max(minimumTreeWidth, value));
}
function TreeEdge({
  commit,
  preview,
}: {
  commit: (width: number) => void;
  preview: (width?: number) => void;
}) {
  const { t } = useI18n();
  const drag = useRef<Drag | null>(null);
  function cancel() {
    drag.current = null;
    preview();
  }
  function resize(event: PointerEvent<HTMLButtonElement>, done = false) {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    const next = treeWidth(start.width + start.start - event.clientX);
    if (!done) return preview(next);
    cancel();
    if (start.start !== event.clientX) commit(next);
  }
  return (
    <button
      type="button"
      aria-label={t("tool.resizeTree")}
      className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none hover:bg-foreground/5 focus-visible:bg-foreground/10"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointer: event.pointerId,
          start: event.clientX,
          width: event.currentTarget.parentElement?.clientWidth ?? 220,
        };
      }}
      onPointerMove={(e) => resize(e)}
      onPointerUp={(e) => resize(e, true)}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onDoubleClick={() => commit(220)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && drag.current) {
          event.preventDefault();
          event.stopPropagation();
          return cancel();
        }
        const current = event.currentTarget.parentElement?.clientWidth ?? 220;
        if (event.key === "ArrowLeft") commit(treeWidth(current + 16));
        if (event.key === "ArrowRight") commit(treeWidth(current - 16));
      }}
    />
  );
}

interface Props {
  frame: RefObject<HTMLElement | null>;
  width?: number;
  adjust: (options: ToolOptions) => void;
  children: ReactNode;
}
export function TreeFrame({ frame, width, adjust, children }: Props) {
  const { t } = useI18n();
  const [preview, resize] = useState<number>();
  const close = () => adjust({ tree: false });
  return (
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("common.close")}
        onClick={close}
        className="absolute inset-0 z-20 hidden bg-transparent @max-[680px]:block"
      />
      <aside
        ref={frame}
        data-testid="solir-workspace-tree"
        aria-label={t("files.explorerTitle")}
        className="relative flex min-h-0 w-[24cqw] max-w-[calc(100%-420px)] min-w-[220px] shrink-0 flex-col border-l border-border bg-background @max-[680px]:absolute @max-[680px]:inset-y-0 @max-[680px]:right-0 @max-[680px]:z-30 @max-[680px]:w-[calc(100%-56px)] @max-[680px]:max-w-[min(360px,calc(100%-56px))] @max-[680px]:min-w-0 @max-[680px]:shadow-lg"
        style={{ width: preview ?? width }}
      >
        <TreeEdge preview={resize} commit={(next) => adjust({ treeWidth: next })} />
        {children}
      </aside>
    </>
  );
}
