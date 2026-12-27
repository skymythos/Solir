import { useState, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { CheckCircle2, Circle, GripVertical } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import type { ShortcutList } from "../../lib/workbenchTools";
import { gridClass, iconButton, tileClass } from "./ShortcutTile";

const dragThreshold = 5;

type Drag = {
  readonly source: string;
  readonly originX: number;
  readonly originY: number;
  readonly x: number;
  readonly y: number;
  readonly target?: string;
};

function targetAt(event: PointerEvent<HTMLButtonElement>) {
  const grid = event.currentTarget.closest("[data-shortcuts]");
  if (!grid) return;
  for (const cell of grid.querySelectorAll<HTMLElement>("[data-shortcut]")) {
    const rect = cell.getBoundingClientRect();
    if (
      event.clientX >= rect.left &&
      event.clientX < rect.right &&
      event.clientY >= rect.top &&
      event.clientY < rect.bottom
    )
      return cell.dataset.shortcut;
  }
}

function keyboardStep(e: KeyboardEvent<HTMLButtonElement>) {
  const grid = e.currentTarget.closest("[data-shortcuts]");
  if (!grid) return;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
  const offset: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -columns,
    ArrowDown: columns,
  };
  return offset[e.key];
}

type GridProps = ShortcutList & {
  readonly onExit: () => void;
  readonly onOrder: (order: string[]) => void;
};

function useDrag({ tools, onOrder, onExit }: GridProps) {
  const [drag, setDrag] = useState<Drag>();
  const moved = useRef(false);
  const move = (source: string, index: number) => {
    const order = tools.map((t) => t.id);
    const from = order.indexOf(source);
    if (from < 0 || !order[index] || index === from) return;
    order.splice(from, 1);
    order.splice(index, 0, source);
    onOrder(order);
  };
  const controls = (id: string, index: number) => ({
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (!e.isPrimary || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      moved.current = false;
      setDrag({ source: id, originX: e.clientX, originY: e.clientY, x: 0, y: 0 });
    },
    onPointerMove(e: PointerEvent<HTMLButtonElement>) {
      if (!drag || drag.source !== id || !e.isPrimary) return;
      const x = e.clientX - drag.originX;
      const y = e.clientY - drag.originY;
      if (!moved.current && Math.hypot(x, y) < dragThreshold) return;
      moved.current = true;
      setDrag({ ...drag, x, y, target: targetAt(e) });
    },
    onPointerUp(e: PointerEvent<HTMLButtonElement>) {
      if (!drag || !e.isPrimary) return;
      setDrag(undefined);
      if (!moved.current) return;
      const target = targetAt(e);
      move(
        id,
        tools.findIndex((t) => t.id === target)
      );
    },
    onLostPointerCapture: () => setDrag(undefined),
    onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (drag) return setDrag(undefined);
        return onExit();
      }
      const step = keyboardStep(e);
      if (!step) return;
      e.preventDefault();
      move(id, index + step);
    },
  });
  return { drag, moved, controls };
}

function dragTransform(drag: Drag | undefined, id: string) {
  if (!drag || drag.source !== id || (!drag.x && !drag.y)) return;
  return "translate3d(" + drag.x + "px," + drag.y + "px,0)";
}

export default function CustomizeGrid(props: GridProps) {
  const { t } = useI18n();
  const { drag, moved, controls } = useDrag(props);
  return (
    <div data-shortcuts="" className={gridClass}>
      {props.tools.map((tool, index) => {
        const checked = props.pins.has(tool.id);
        const transform = dragTransform(drag, tool.id);
        let Marker = Circle;
        if (checked) Marker = CheckCircle2;
        const handle = controls(tool.id, index);
        return (
          <div
            key={tool.id}
            data-shortcut={tool.id}
            className={cn(
              "min-w-0 rounded-2xl",
              drag?.target === tool.id && !transform && "ring-2 ring-ring"
            )}
          >
            <div
              className={cn("relative rounded-2xl", transform && "z-10 shadow-lg")}
              style={{ transform }}
            >
              <button
                type="button"
                aria-pressed={checked}
                aria-label={t("workbench.pin", { tool: tool.label })}
                className={cn(tileClass, "touch-manipulation")}
                title={tool.label}
                {...handle}
                onClick={(e) => {
                  if (!moved.current || e.detail === 0) props.onToggle(tool.id);
                }}
              >
                <Marker
                  className={cn(
                    "size-4 text-muted-foreground",
                    checked && "fill-blue-500 text-white"
                  )}
                />
                <span className="max-w-full truncate">{tool.label}</span>
              </button>
              <button
                type="button"
                aria-label={t("workbench.move", { tool: tool.label })}
                className={cn(
                  iconButton,
                  "absolute right-2.5 top-3.5 cursor-grab touch-none active:cursor-grabbing @md:right-4.5"
                )}
                {...handle}
              >
                <GripVertical className="size-4" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
