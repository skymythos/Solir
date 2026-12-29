import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { attachTauriTitlebarZoom, isTitlebarDragTarget } from "./tauriTitlebarZoom";

function setupHost() {
  const invoke = vi.fn<(cmd: string, args?: unknown) => Promise<boolean>>(async () => true);
  vi.stubGlobal("solirHost", "tauri-2");
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const detach = attachTauriTitlebarZoom(document);
  return { invoke, detach };
}

interface MouseOpts {
  readonly x?: number;
  readonly y?: number;
  readonly button?: number;
}

function dispatchMouse(
  target: Element,
  type: "mousedown" | "mouseup",
  detail: number,
  opts: MouseOpts = {}
): MouseEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: opts.button ?? 0,
    detail,
    clientX: opts.x ?? 240,
    clientY: opts.y ?? 18,
  });
  target.dispatchEvent(event);
  return event;
}

function doubleClick(
  target: Element,
  coords: {
    readonly downX?: number;
    readonly downY?: number;
    readonly upX?: number;
    readonly upY?: number;
  } = {}
) {
  const downX = coords.downX ?? 240;
  const downY = coords.downY ?? 18;
  const upX = coords.upX ?? downX;
  const upY = coords.upY ?? downY;
  dispatchMouse(target, "mousedown", 1, { x: downX, y: downY });
  dispatchMouse(target, "mouseup", 1, { x: downX, y: downY });
  const down2 = dispatchMouse(target, "mousedown", 2, { x: downX, y: downY });
  const up2 = dispatchMouse(target, "mouseup", 2, { x: upX, y: upY });
  return { down2, up2 };
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("attachTauriTitlebarZoom", () => {
  it("toggles work-area zoom when double-clicking deep titlebar strips or non-interactive headings", () => {
    const { invoke, detach } = setupHost();
    const header = document.createElement("header");
    header.setAttribute("data-tauri-drag-region", "deep");
    const group = document.createElement("div");
    const heading = document.createElement("h1");
    heading.textContent = "Solir";
    group.append(heading);
    header.append(group);
    document.body.append(header);

    const bubbleSpy = vi.fn();
    document.addEventListener("mouseup", bubbleSpy);
    try {
      expect(isTitlebarDragTarget([heading, group, header, document.body])).toBe(true);
      const { down2, up2 } = doubleClick(heading, { downX: 300, downY: 20, upX: 302, upY: 21 });
      expect(down2.defaultPrevented).toBe(true);
      expect(up2.defaultPrevented).toBe(true);
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(invoke).toHaveBeenCalledWith("window_toggle_work_area_zoom");
      expect(bubbleSpy).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener("mouseup", bubbleSpy);
      detach();
    }
  });

  it("leaves single-click mousedown unblocked for native window dragging and cancels zoom on drag movement", () => {
    const { invoke, detach } = setupHost();
    const bar = document.createElement("div");
    bar.setAttribute("data-tauri-drag-region", "deep");
    document.body.append(bar);

    const bubbleDown = vi.fn();
    document.addEventListener("mousedown", bubbleDown);
    try {
      const single = dispatchMouse(bar, "mousedown", 1, { x: 120, y: 14 });
      expect(single.defaultPrevented).toBe(false);
      expect(bubbleDown).toHaveBeenCalledTimes(1);
      expect(invoke).not.toHaveBeenCalled();

      doubleClick(bar, { downX: 120, downY: 14, upX: 132, upY: 14 });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("mousedown", bubbleDown);
      detach();
    }
  });

  it("excludes buttons, inputs, tablists, draggable tabs, and explicit non-drag subtrees", () => {
    const { invoke, detach } = setupHost();
    const bar = document.createElement("div");
    bar.setAttribute("data-tauri-drag-region", "deep");

    const button = document.createElement("button");
    const buttonIcon = document.createElement("span");
    button.append(buttonIcon);

    const tablist = document.createElement("div");
    tablist.setAttribute("role", "tablist");
    tablist.setAttribute("data-tauri-drag-region", "false");
    const tabGap = document.createElement("div");
    tablist.append(tabGap);

    const roleButton = document.createElement("div");
    roleButton.setAttribute("role", "button");

    bar.append(button, tablist, roleButton);
    document.body.append(bar);

    try {
      doubleClick(buttonIcon);
      doubleClick(tabGap);
      doubleClick(roleButton);
      dispatchMouse(bar, "mousedown", 2, { x: 180, y: 16, button: 2 });
      dispatchMouse(bar, "mouseup", 2, { x: 180, y: 16, button: 2 });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      detach();
    }
  });
});
