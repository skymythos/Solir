import type { ApprovalPrompt } from "@solir/native-spec";
import en from "../../../../packages/i18n/locales/en-US/native.json";
import zh from "../../../../packages/i18n/locales/zh-CN/native.json";

export type ApprovalScope = "deny" | "once" | "project";
export type ApprovalCardPrompt = ApprovalPrompt & {
  domain: boolean;
  turn: boolean;
  decide: (choice: ApprovalScope) => void;
};

const millisecondsPerSecond = 1_000;
const menuGapPx = 8;
const clipOverflowPattern = /^(auto|scroll|hidden|clip)$/;

export function expiryMillis(seconds: number | bigint) {
  return Number(seconds) * millisecondsPerSecond;
}

const choiceStyle = `
  :host {display:block; min-width:0; color:var(--foreground); font:inherit; overflow-wrap:anywhere}
  section {max-height:19vh; overflow:auto; white-space:pre-wrap; font-size:13px; line-height:1.45; unicode-bidi:plaintext}
  details {font-size:13px; line-height:1.5}
  summary {cursor:pointer; font-weight:500; list-style-position:inside}
  summary:focus-visible {outline:2px solid var(--ring); outline-offset:2px}
  details section {margin-top:6px; padding-inline-start:12px; border-inline-start:1px solid var(--border)}
  small {display:block; margin-top:2px; font:11.5px/1.45 ui-monospace,monospace; color:var(--muted-foreground)}
  footer {display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; margin-top:6px; gap:4px}
  button {font:inherit; font-weight:500; border:0; border-radius:7px; background:none; color:var(--muted-foreground); padding:5px 9px; cursor:pointer}
  button:hover {background:var(--secondary); color:var(--foreground)}
  button:last-child {background:var(--foreground); color:var(--background)}
  button:last-child:hover {opacity:.85}
  :host([data-layout="thread"]) {display:flex; flex-wrap:wrap; align-items:center; gap:10px}
  :host([data-layout="thread"]) section {flex:1 1 280px; min-width:0; overflow-wrap:anywhere; font:12.5px/1.5 ui-monospace,monospace}
  :host([data-layout="thread"]) small {font:12px/1.4 -apple-system,sans-serif; margin-top:4px}
  :host([data-layout="thread"]) footer {margin:0 0 0 auto}
  footer details {position:relative}
  footer summary {display:flex; justify-content:center; align-items:center; width:24px; height:28px; line-height:1; font-size:11px; background:var(--foreground); color:var(--background); border-radius:0 7px 7px 0; margin-left:-3px; list-style:none}
  footer summary:hover {opacity:.85}
  footer summary::-webkit-details-marker {display:none}
  footer details button:last-child {position:absolute; right:0; top:34px; z-index:20; text-align:left; width:min(280px,68vw); padding:12px; border-radius:10px; background:var(--popover,var(--card)); color:var(--popover-foreground,var(--foreground)); border:1px solid var(--border-strong,var(--border)); box-shadow:0 10px 28px -6px rgba(0,0,0,.22)}
  footer details button:last-child:hover {opacity:1; background:var(--secondary); color:var(--foreground)}
  footer details.above button:last-child {top:auto; bottom:34px}
  footer>button:nth-child(2) {background:var(--foreground);color:var(--background)}
  footer:has(details)>button:nth-child(2) {border-radius:7px 0 0 7px}
  :host([data-layout="thread"]) button {font-size:12px; min-height:28px}
  :host([data-layout="overview"]) {display:flex; flex-wrap:wrap; align-items:center; gap:12px 8px}
  :host([data-layout="overview"]) > details {flex:1 0 100%; min-width:0}
  :host([data-layout="overview"]) section {box-sizing:border-box; width:100%; min-width:0; padding:8px 12px; border-radius:var(--radius); background:color-mix(in srgb,var(--foreground) 4%,transparent); font:13px/1.5 var(--font-mono,monospace)}
  :host([data-layout="overview"]) footer {margin:0 0 0 auto; gap:8px}
  :host([data-layout="overview"]) footer>button {min-height:28px; padding:0 10px; font-size:12px; border-radius:calc(var(--radius) - 2px)}
  :host([data-layout="overview"]) footer>button:first-child {border:1px solid var(--border); color:var(--foreground)}
  :host([data-layout="overview"]) footer>button:nth-child(2) {background:var(--primary); color:var(--primary-foreground)}
  :host([data-layout="overview"]) footer:has(details)>button:nth-child(2) {border-end-end-radius:0; border-start-end-radius:0}
  :host([data-layout="overview"]) footer summary {margin-left:-7px; background:var(--primary); color:var(--primary-foreground)}
  button:disabled {opacity:.5;cursor:default}
  button:focus-visible {outline:2px solid var(--ring); outline-offset:2px}
`;

function parentElementOrHost(node: Element): HTMLElement | null {
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode();
  if (root instanceof ShadowRoot && root.host instanceof HTMLElement) return root.host;
  return null;
}

function clipsVerticalOverflow(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  return clipOverflowPattern.test(style.overflowY) || clipOverflowPattern.test(style.overflow);
}

function clampComposerBottom(doc: Document, bounds: DOMRect, currentBottom: number): number {
  let bottom = currentBottom;
  for (const dock of doc.querySelectorAll<HTMLElement>(
    "[data-above-composer-portal], .solir-composer-glass"
  )) {
    const rect = dock.getBoundingClientRect();
    if (rect.bottom <= rect.top || rect.right <= bounds.left || rect.left >= bounds.right) continue;
    if (rect.top >= bounds.bottom - 4) bottom = Math.min(bottom, rect.top);
  }
  return bottom;
}

function visibleVerticalBounds(origin: Element, bounds: DOMRect): { top: number; bottom: number } {
  let top = 0;
  let bottom = window.innerHeight;
  const docEl = origin.ownerDocument.documentElement;
  for (let el = parentElementOrHost(origin); el && el !== docEl; el = parentElementOrHost(el)) {
    if (!clipsVerticalOverflow(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.bottom <= rect.top) continue;
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  bottom = clampComposerBottom(origin.ownerDocument, bounds, bottom);
  return { top, bottom };
}

function shouldOpenMenuAbove(toggle: HTMLElement, remember: HTMLButtonElement): boolean {
  const bounds = toggle.getBoundingClientRect();
  const menuHeight = Math.max(remember.offsetHeight, remember.getBoundingClientRect().height);
  const visible = visibleVerticalBounds(toggle, bounds);
  const spaceBelow = visible.bottom - bounds.bottom;
  const spaceAbove = bounds.top - visible.top;
  return spaceBelow < menuHeight + menuGapPx && spaceAbove > spaceBelow;
}

function attachMenu(
  actions: HTMLElement,
  menu: HTMLDetailsElement,
  toggle: HTMLElement,
  remember: HTMLButtonElement
) {
  const hint = document.createElement("small");
  toggle.tabIndex = 0;
  toggle.setAttribute("aria-label", remember.textContent);
  hint.textContent = remember.title;
  remember.append(hint);
  menu.append(toggle, remember);
  remember.addEventListener("mousedown", (event) => event.preventDefault());
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    menu.classList.toggle("above", shouldOpenMenuAbove(toggle, remember));
    const root = toggle.getRootNode();
    if (root instanceof ShadowRoot && !menu.contains(root.activeElement)) {
      toggle.focus({ preventScroll: true });
    }
  });
  menu.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && menu.contains(event.relatedTarget)) return;
    menu.open = false;
  });
  actions.append(menu);
}

function choiceButtons(
  prompt: ApprovalCardPrompt,
  root: ShadowRoot,
  copy: typeof en,
  domain: boolean
) {
  const actions = document.createElement("footer");
  let sent = false;
  const decide = (event: Event, choice: ApprovalScope) => {
    if (!event.isTrusted || !root.host.isConnected || !root.contains(actions)) return;
    if (Date.now() >= expiryMillis(prompt.expiresAtUnix) || sent) return;
    sent = true;
    if (event.currentTarget instanceof HTMLButtonElement)
      event.currentTarget.textContent = copy["approval.awaitingSignature"];
    for (const button of actions.querySelectorAll("button")) button.disabled = true;
    prompt.decide(choice);
  };
  const add = (choice: ApprovalScope, label: string, title = "") => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = title;
    button.addEventListener("click", (event) => decide(event, choice));
    actions.append(button);
  };
  add("deny", copy["approval.rejectButton"]);
  add("once", copy["approval.approveButton"]);
  const menu = document.createElement("details");
  if (prompt.allowRememberForProject) {
    const toggle = document.createElement("summary");
    toggle.textContent = "﹀";
    if (domain) add("project", copy["approval.rememberHost"], copy["approval.hostHint"]);
    if (!domain) add("project", copy["approval.remember"], copy["approval.rememberHint"]);
    const remember = actions.lastElementChild;
    if (remember instanceof HTMLButtonElement) attachMenu(actions, menu, toggle, remember);
  }
  actions.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (menu.open) {
      menu.open = false;
      return;
    }
    decide(event, "deny");
  });
  return actions;
}

export function renderChoice(prompt: ApprovalCardPrompt, root: ShadowRoot) {
  let copy = en;
  if (document.documentElement.lang.startsWith("zh")) copy = zh;
  const target = document.createElement("section");
  target.textContent = prompt.targetResource;
  const { domain, turn } = prompt;
  if (domain) target.textContent = copy["approval.network"] + " · " + prompt.targetResource;
  if (!domain && !turn && prompt.impactScope && prompt.impactScope !== prompt.targetResource) {
    const scope = document.createElement("small");
    scope.textContent = prompt.impactScope;
    target.append(scope);
  }
  const style = document.createElement("style");
  style.textContent = choiceStyle;
  const actions = choiceButtons(prompt, root, copy, domain);
  let content = target;
  if (turn) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = copy["approval.runTurn"];
    details.append(summary, target);
    content = details;
  }
  root.replaceChildren(style, content, actions);
  if (root.host.getAttribute("data-layout") !== "overview") return;
  const location = document.createElement("slot");
  location.name = "location";
  actions.before(location);
}
