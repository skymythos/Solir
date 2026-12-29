import { getTauriInternals } from "./tauriNativeModules";

const DRAG_REGION_ATTR = "data-tauri-drag-region";
const DOUBLE_CLICK_COUNT = 2;
const DOUBLE_CLICK_SLOP_PX = 4;

const INTERACTIVE_TAGS = new Set([
  "A",
  "BUTTON",
  "INPUT",
  "SELECT",
  "TEXTAREA",
  "LABEL",
  "SUMMARY",
]);

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "tablist",
  "checkbox",
  "radio",
  "switch",
  "option",
  "combobox",
  "slider",
  "textbox",
  "searchbox",
]);

function noop(): void {}

function isInteractiveElement(el: HTMLElement): boolean {
  if (INTERACTIVE_TAGS.has(el.tagName)) return true;
  if (el.getAttribute("draggable") === "true") return true;
  const editable = el.getAttribute("contenteditable");
  if (editable !== null && editable !== "false") return true;
  const tabIndex = el.getAttribute("tabindex");
  if (tabIndex !== null && tabIndex !== "-1") return true;
  const role = el.getAttribute("role");
  if (role !== null && INTERACTIVE_ROLES.has(role)) return true;
  return false;
}

function classifyDragNode(node: EventTarget, origin: EventTarget | undefined): boolean | null {
  if (!(node instanceof HTMLElement)) return null;
  const attr = node.getAttribute(DRAG_REGION_ATTR);
  if (attr === "false") return false;
  if (attr === null && isInteractiveElement(node)) return false;
  if (attr === "deep") return true;
  if (attr === "" || attr === "true") return node === origin;
  return null;
}

export function isTitlebarDragTarget(path: readonly EventTarget[]): boolean {
  const origin = path[0];
  for (const node of path) {
    const decision = classifyDragNode(node, origin);
    if (decision !== null) return decision;
  }
  return false;
}

export function attachTauriTitlebarZoom(
  doc: Document | undefined = globalThis.document
): () => void {
  const tauri = getTauriInternals();
  if (!tauri || !doc) return noop;
  let armed: { readonly x: number; readonly y: number } | null = null;

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || event.detail !== DOUBLE_CLICK_COUNT) {
      armed = null;
      return;
    }
    if (!isTitlebarDragTarget(event.composedPath())) {
      armed = null;
      return;
    }
    armed = { x: event.clientX, y: event.clientY };
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onMouseUp = (event: MouseEvent) => {
    const start = armed;
    armed = null;
    if (!start || event.button !== 0 || event.detail < DOUBLE_CLICK_COUNT) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > DOUBLE_CLICK_SLOP_PX) return;
    if (!isTitlebarDragTarget(event.composedPath())) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void tauri.invoke("window_toggle_work_area_zoom").catch(noop);
  };

  doc.addEventListener("mousedown", onMouseDown, true);
  doc.addEventListener("mouseup", onMouseUp, true);
  return () => {
    armed = null;
    doc.removeEventListener("mousedown", onMouseDown, true);
    doc.removeEventListener("mouseup", onMouseUp, true);
  };
}
