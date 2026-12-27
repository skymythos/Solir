import { useRef, type PointerEvent } from "react";
import type { BrowserAnnotationItem } from "@solir/stave";

const edgePadding = 8;

type Point = { x: number; y: number };

function clamp(n: number, max: number) {
  return Math.max(edgePadding, Math.min(n, max - edgePadding));
}

export function useNotePosition(item: BrowserAnnotationItem, scale: number) {
  const drag = useRef<{ offset: Point; previous?: Point } | undefined>(undefined);
  const manual = useRef<Point | undefined>(undefined);
  const current = useRef<HTMLDialogElement | null>(null);
  const { x, y, width, height } = item.rect;
  const rect = { left: x * scale, top: y * scale, width: width * scale, height: height * scale };
  function place() {
    const node = current.current;
    const parent = node?.parentElement;
    if (!parent || !node) return;
    const spaceX = parent.clientWidth - node.offsetWidth;
    const spaceY = parent.clientHeight - node.offsetHeight;
    let top = rect.top + rect.height + 10;
    if (top + 8 > spaceY && rect.top > node.offsetHeight + 18)
      top = rect.top - node.offsetHeight - 10;
    const left = rect.left + (rect.width - node.offsetWidth) / 2;
    node.style.top = clamp(manual.current?.y ?? top, spaceY) + "px";
    node.style.left = clamp(manual.current?.x ?? left, spaceX) + "px";
  }
  function editor(node: HTMLDialogElement | null) {
    current.current = node;
    const parent = node?.parentElement;
    if (!node || !parent) return;
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(parent);
    observer.observe(node);
    return () => observer.disconnect();
  }
  function down(event: PointerEvent<HTMLButtonElement>) {
    const dialog = current.current;
    if (!dialog || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      offset: { x: event.clientX - dialog.offsetLeft, y: event.clientY - dialog.offsetTop },
      previous: manual.current,
    };
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    if (!drag.current) return;
    const { offset } = drag.current;
    manual.current = { x: event.clientX - offset.x, y: event.clientY - offset.y };
    place();
  }
  function cancel() {
    manual.current = drag.current?.previous;
    drag.current = undefined;
    place();
  }
  const handle = {
    onPointerDown: down,
    onPointerMove: move,
    onPointerCancel: cancel,
    onLostPointerCapture: () => {
      drag.current = undefined;
    },
    onDoubleClick: () => {
      manual.current = undefined;
      place();
    },
  };
  return { rect, editor, handle };
}
