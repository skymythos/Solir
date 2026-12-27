import type { KeyboardEvent, PointerEvent } from "react";
import { useI18n, type MessageKey } from "../../../i18n";
import { cn } from "../../../lib/utils";
import type { BrowserSurface } from "./useBrowserSurface";
import type { Edge } from "./useDevice";

const controls: ReadonlyArray<[Edge, string, MessageKey]> = [
  ["left", "-left-5 top-0 h-full w-5 cursor-ew-resize after:h-9 after:w-[3px]", "device.left"],
  ["right", "-right-5 top-0 h-full w-5 cursor-ew-resize after:h-9 after:w-[3px]", "device.right"],
  [
    "bottom",
    "top-full left-0 h-5 w-full cursor-ns-resize after:h-[3px] after:w-9",
    "device.bottom",
  ],
  ["bottom-left", "top-full -left-5 size-5 cursor-nesw-resize", "device.lowerLeft"],
  ["bottom-right", "top-full -right-5 size-5 cursor-nwse-resize", "device.lowerRight"],
];

type Device = BrowserSurface["device"];
function keyResize(device: Device, edge: Edge, e: KeyboardEvent<HTMLButtonElement>) {
  if (e.key === "Escape") return device.end();
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
  e.preventDefault();
  let { width, height } = device.size;
  const step = 1 + 9 * Number(e.shiftKey);
  const horizontal = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
  const vertical = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
  if (edge !== "bottom") width += horizontal * step * (1 - 2 * Number(edge.endsWith("left")));
  if (edge.startsWith("bottom")) height += vertical * step;
  device.resize({ width, height });
}

export function DeviceHandles({ device }: { device: Device }) {
  const { t } = useI18n();
  if (!device.enabled || !device.responsive) return null;
  function begin(edge: Edge, event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    device.start(edge, event);
  }
  return (
    <>
      {controls.map(([edge, cls, key]) => (
        <button
          key={edge}
          type="button"
          aria-label={t(key)}
          title={t(key)}
          className={cn(
            "absolute grid touch-none place-items-center text-muted-foreground/40 outline-ring after:rounded-full after:bg-current hover:text-muted-foreground active:text-foreground",
            cls
          )}
          onPointerDown={(event) => begin(edge, event)}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) device.move(event);
          }}
          onPointerCancel={() => device.end()}
          onPointerUp={(event) => device.end(event)}
          onKeyDown={(event) => keyResize(device, edge, event)}
        />
      ))}
    </>
  );
}
