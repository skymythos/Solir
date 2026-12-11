import type { BrowserAnnotationPin, BrowserAnnotationRect } from "../shared/bridgeContract";

export interface ParsedAnnotationPick {
  readonly url: string;
  readonly selector: string;
  readonly tagName: string;
  readonly textExcerpt: string;
  readonly rect: BrowserAnnotationRect;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function readTrimmedString(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  return "";
}

function parseRect(raw: unknown): BrowserAnnotationRect | null {
  if (!isRecord(raw)) return null;
  if (
    !isFiniteNum(raw.x) ||
    !isFiniteNum(raw.y) ||
    !isFiniteNum(raw.width) ||
    !isFiniteNum(raw.height)
  ) {
    return null;
  }
  return {
    x: Math.max(0, Math.round(raw.x)),
    y: Math.max(0, Math.round(raw.y)),
    width: Math.max(1, Math.round(raw.width)),
    height: Math.max(1, Math.round(raw.height)),
  };
}

export function parseAnnotationConsoleMessage(
  message: string,
  nonce: string
): ParsedAnnotationPick | null {
  if (!nonce || !message.startsWith(nonce)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(message.slice(nonce.length));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const rect = parseRect(parsed.rect);
  if (rect === null) return null;
  const selector = readTrimmedString(parsed.selector);
  const tagName = readTrimmedString(parsed.tagName).toLowerCase();
  const url = readTrimmedString(parsed.url);
  if (!selector || !tagName || !url) return null;
  return {
    url,
    selector: selector.slice(0, 240),
    tagName: tagName.slice(0, 32),
    textExcerpt: readTrimmedString(parsed.textExcerpt).slice(0, 160),
    rect,
  };
}

const OVERLAY_SELECTOR_HELPERS = `
    const cssEscape = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/[^a-zA-Z0-9_-]/g, "\\\\$&"));
    const buildSelector = (el) => {
      if (el.id && document.querySelectorAll("#" + cssEscape(el.id)).length === 1) {
        return "#" + cssEscape(el.id);
      }
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 4 && cur !== document.body) {
        let seg = cur.tagName.toLowerCase();
        if (cur.id) {
          parts.unshift("#" + cssEscape(cur.id));
          break;
        }
        const cls = Array.from(cur.classList || []).filter((c) => c && c.length < 32 && !c.includes(":")).slice(0, 2);
        if (cls.length > 0) seg += "." + cls.map(cssEscape).join(".");
        const parent = cur.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter((s) => s.tagName === cur.tagName);
          if (same.length > 1) seg += ":nth-of-type(" + (same.indexOf(cur) + 1) + ")";
        }
        parts.unshift(seg);
        cur = parent;
      }
      return parts.join(" > ") || el.tagName.toLowerCase();
    };
    const extractText = (el) => {
      const raw = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("placeholder") || el.innerText || el.textContent || "";
      return String(raw).replace(/\\s+/g, " ").trim().slice(0, 120);
    };
`;

const OVERLAY_MOVE_HANDLER = `
    const onMove = (ev) => {
      const target = document.elementFromPoint(ev.clientX, ev.clientY);
      if (!target || target === document.documentElement || target === document.body) {
        box.style.display = "none";
        label.style.display = "none";
        return;
      }
      const r = target.getBoundingClientRect();
      box.style.display = "block";
      box.style.left = r.left + "px";
      box.style.top = r.top + "px";
      box.style.width = Math.max(2, r.width) + "px";
      box.style.height = Math.max(2, r.height) + "px";
      const tag = target.tagName.toLowerCase();
      const idStr = target.id ? "#" + target.id : "";
      label.textContent = tag + idStr + "  " + Math.round(r.width) + "x" + Math.round(r.height);
      label.style.display = "block";
      const topPos = r.top > 28 ? r.top - 26 : Math.min(window.innerHeight - 24, r.bottom + 6);
      label.style.left = Math.max(6, Math.min(window.innerWidth - 180, r.left)) + "px";
      label.style.top = Math.max(6, topPos) + "px";
    };
`;

export function buildAnnotationOverlayScript(nonce: string, enabled: boolean): string {
  const safeNonce = JSON.stringify(nonce);
  const safeEnabled = JSON.stringify(enabled);
  return `(() => {
    const ROOT_ID = "__solir_annotator_root__";
    const KEY = "__solirAnnotatorState";
    const prev = window[KEY];
    if (prev && typeof prev.cleanup === "function") {
      prev.cleanup();
      delete window[KEY];
    }
    const existing = document.getElementById(ROOT_ID);
    if (existing) existing.remove();
    document.documentElement.style.removeProperty("cursor");
    if (!${safeEnabled}) return;

    const host = document.createElement("div");
    host.id = ROOT_ID;
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "closed" });
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;display:none;box-sizing:border-box;border:2px solid #191816;background:rgba(25,24,22,0.08);border-radius:6px;box-shadow:0 0 0 1px rgba(255,255,255,0.92);pointer-events:none;transition:all 60ms ease-out;";
    const label = document.createElement("div");
    label.style.cssText = "position:fixed;display:none;padding:3px 7px;border-radius:6px;background:#191816;color:#f8f7f2;font:600 11px/1.2 -apple-system,BlinkMacSystemFont,ui-monospace,monospace;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.22);pointer-events:none;";
    shadow.append(box, label);
    document.documentElement.appendChild(host);
    document.documentElement.style.cursor = "crosshair";
    ${OVERLAY_SELECTOR_HELPERS}
    ${OVERLAY_MOVE_HANDLER}
    const onClick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      const target = document.elementFromPoint(ev.clientX, ev.clientY);
      if (!target) return;
      const r = target.getBoundingClientRect();
      const payload = {
        url: window.location.href,
        selector: buildSelector(target),
        tagName: target.tagName.toLowerCase(),
        textExcerpt: extractText(target),
        rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      };
      console.info(${safeNonce} + JSON.stringify(payload));
    };
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("click", onClick, true);
    window[KEY] = {
      cleanup() {
        window.removeEventListener("mousemove", onMove, true);
        window.removeEventListener("click", onClick, true);
        document.documentElement.style.removeProperty("cursor");
        host.remove();
      },
    };
  })();`;
}

export function buildSyncPinsScript(pins: readonly BrowserAnnotationPin[]): string {
  const safePins = JSON.stringify(pins);
  return `(() => {
    const ROOT_ID = "__solir_pins_root__";
    const KEY = "__solirPinsState";
    const prev = window[KEY];
    if (prev && typeof prev.cleanup === "function") {
      prev.cleanup();
      delete window[KEY];
    }
    const existing = document.getElementById(ROOT_ID);
    if (existing) existing.remove();
    const pins = ${safePins};
    if (!Array.isArray(pins) || pins.length === 0) return;

    const host = document.createElement("div");
    host.id = ROOT_ID;
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;";
    const shadow = host.attachShadow({ mode: "closed" });
    const layer = document.createElement("div");
    shadow.appendChild(layer);
    document.documentElement.appendChild(host);

    const renderPins = () => {
      layer.textContent = "";
      for (const pin of pins) {
        let el = null;
        try {
          el = document.querySelector(pin.selector);
        } catch {}
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const ring = document.createElement("div");
        ring.style.cssText = "position:fixed;border:1.5px solid #191816;border-radius:6px;background:rgba(25,24,22,0.05);box-shadow:0 0 0 1px rgba(255,255,255,0.85);pointer-events:none;";
        ring.style.left = r.left + "px";
        ring.style.top = r.top + "px";
        ring.style.width = r.width + "px";
        ring.style.height = r.height + "px";
        const badge = document.createElement("div");
        badge.textContent = String(pin.index);
        badge.style.cssText = "position:fixed;min-width:20px;height:20px;padding:0 5px;border-radius:999px;background:#191816;color:#f8f7f2;border:1.5px solid #ffffff;font:700 11px/18px -apple-system,BlinkMacSystemFont,sans-serif;text-align:center;box-shadow:0 2px 6px rgba(0,0,0,0.25);pointer-events:none;";
        badge.style.left = Math.max(4, r.left - 8) + "px";
        badge.style.top = Math.max(4, r.top - 10) + "px";
        layer.append(ring, badge);
      }
    };
    renderPins();
    window.addEventListener("scroll", renderPins, true);
    window.addEventListener("resize", renderPins, true);
    window[KEY] = {
      cleanup() {
        window.removeEventListener("scroll", renderPins, true);
        window.removeEventListener("resize", renderPins, true);
        host.remove();
      },
    };
  })();`;
}
