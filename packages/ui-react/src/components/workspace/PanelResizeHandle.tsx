import { useRef, type PointerEvent, type KeyboardEvent } from "react";
import { PANEL_LIMITS, panelWidth } from "@solir/stave";
import { useDispatch } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";

type Side = keyof typeof PANEL_LIMITS;

function direction(side: Side) {
  if (side !== "left") return -1;
  return 1;
}

export function PanelResizeHandle({ side, width }: { side: Side; width: number }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const drag = useRef<{ x: number; width: number } | null>(null);
  const { initial, min, max } = PANEL_LIMITS[side];
  let label = t("sidebar.resize");
  if (side === "right") label = t("workbench.resize");
  if (side === "summary") label = t("activity.resize");
  const commit = (value: number) =>
    void dispatch({ kind: "ui.setPanelWidth", side, width: panelWidth(side, value) });
  const onStart = (e: PointerEvent<HTMLInputElement>) => {
    if (e.button !== 0) return;
    const element = e.currentTarget;
    e.preventDefault();
    element.focus({ preventScroll: true });
    element.setPointerCapture(e.pointerId);
    drag.current = {
      x: e.clientX,
      width: element.parentElement?.getBoundingClientRect().width ?? width,
    };
  };
  const onMove = (e: PointerEvent<HTMLInputElement>) => {
    const parent = e.currentTarget.parentElement;
    const start = drag.current;
    if (!parent || !start) return;
    const next = panelWidth(side, start.width + direction(side) * (e.clientX - start.x));
    parent.style.width = `${next}px`;
  };
  const finish = (e: PointerEvent<HTMLInputElement>) => {
    const parent = e.currentTarget.parentElement;
    if (!parent || !drag.current) return;
    drag.current = null;
    if (e.type === "pointercancel") {
      parent.style.width = `${width}px`;
      return;
    }
    commit(parent.getBoundingClientRect().width);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = 16 * direction(side);
    const targets: Record<string, number> = {
      Home: min,
      End: max,
      ArrowLeft: width - step,
      ArrowRight: width + step,
    };
    const target = targets[event.key];
    if (typeof target !== "number") return;
    event.preventDefault();
    commit(target);
  };
  return (
    <input
      type="range"
      min={min}
      max={max}
      value={width}
      onChange={(e) => commit(e.currentTarget.valueAsNumber)}
      aria-label={label}
      data-testid={`solir-resize-${side}`}
      className={cn(
        "absolute inset-y-0 z-20 m-0 h-full w-1.5 appearance-none border-0 bg-transparent [&::-webkit-slider-thumb]:appearance-none touch-none cursor-col-resize select-none transition-colors hover:bg-primary/25 focus-visible:bg-primary/35 active:bg-primary/40",
        side === "left" && "right-0",
        side !== "left" && "left-0"
      )}
      onDoubleClick={() => commit(initial)}
      onPointerDown={onStart}
      onPointerMove={onMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={onKeyDown}
    />
  );
}
