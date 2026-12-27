import { useState } from "react";
import { DEVICE_PRESETS, deviceSize, deviceLayout, type ViewSize } from "@solir/stave";
import type { useToolView } from "../../ui/ToolChrome";

export type Edge = "left" | "right" | "bottom" | "bottom-left" | "bottom-right";
type Point = { clientX: number; clientY: number };
interface Drag extends Point {
  edge: Edge;
  start: ViewSize;
  scale: number;
  available: ViewSize;
}

function resized(drag: Drag, point: Point) {
  const { start, edge, scale, available } = drag;
  let { width, height } = start;
  const horizontal = point.clientX - drag.clientX;
  const vertical = point.clientY - drag.clientY;
  if (edge !== "bottom") {
    const sign = 1 - 2 * Number(edge.endsWith("left"));
    width = Math.min(available.width / scale, width + (2 * sign * horizontal) / scale);
  }
  if (edge.startsWith("bottom"))
    height = Math.min(available.height / scale, height + vertical / scale);
  return deviceSize({ width, height });
}

function rotated({ width, height }: ViewSize) {
  return deviceSize({ width: height, height: width });
}

export function useDevice({ options, adjust }: ReturnType<typeof useToolView>) {
  const [panel, measure] = useState<ViewSize>({ width: 0, height: 0 });
  const [drag, setDrag] = useState<Drag>();
  const [draft, preview] = useState<ViewSize>();
  const preset =
    DEVICE_PRESETS.find((item) => item.id === options.previewPreset) ?? DEVICE_PRESETS[0];
  const responsive = preset.id === "responsive";
  const enabled = !!options.previewEnabled;
  let target: ViewSize = preset;
  if (responsive)
    target = {
      width: options.previewWidth ?? preset.width,
      height: options.previewHeight ?? preset.height,
    };
  if (!responsive && options.previewRotated) target = rotated(preset);
  const size = draft ?? target;
  const frame = deviceLayout(panel, size);
  function resize(next: ViewSize) {
    const { width, height } = deviceSize(next);
    adjust({
      previewPreset: "responsive",
      previewRotated: false,
      previewWidth: width,
      previewHeight: height,
    });
  }
  function select(id: string) {
    const item = DEVICE_PRESETS.find((entry) => entry.id === id);
    if (item) adjust({ previewPreset: item.id, previewRotated: false });
  }
  function rotate() {
    if (responsive) return resize(rotated(size));
    adjust({ previewRotated: !options.previewRotated });
  }
  function start(edge: Edge, { clientX, clientY }: Point) {
    const available = { width: panel.width - 40, height: panel.height - 20 };
    setDrag({ edge, clientX, clientY, start: size, scale: frame.scale, available });
  }
  function move(point: Point) {
    if (drag) preview(resized(drag, point));
  }
  function end(point?: Point) {
    if (drag && point) resize(resized(drag, point));
    setDrag(undefined);
    preview(undefined);
  }
  return {
    enabled,
    responsive,
    preset,
    size,
    frame,
    measure,
    resize,
    select,
    rotate,
    start,
    move,
    end,
    dragging: !!drag,
  };
}
