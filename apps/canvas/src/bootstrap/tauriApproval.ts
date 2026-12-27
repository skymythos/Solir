import { onExpiry, type ScheduledHandle } from "@solir/stave";
import type { ApprovalPrompt } from "@solir/native-spec";
import {
  ApprovalKind,
  FRAME_KIND,
  ApprovalRecordSchema,
  ApprovalRequestSchema,
  ClefOp,
  fromBinary,
  PbApprovalStatus,
  RiskLevel,
  RpcRequestSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  type ApprovalRequest,
} from "@solir/protocol";
import en from "../../../../packages/i18n/locales/en-US/native.json";
import zh from "../../../../packages/i18n/locales/zh-CN/native.json";

type Scope = "deny" | "once" | "project";
type Card = ApprovalPrompt & { domain: boolean; turn: boolean; decide: (choice: Scope) => void };
type Entry = {
  request: ApprovalRequest;
  timer: ScheduledHandle;
  card?: Card;
  cancel?: () => void;
};
type Tauri = { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
const millisecondsPerSecond = 1_000;
const HEADER_BYTES = 5;

function expiryMillis(seconds: number | bigint) {
  return Number(seconds) * millisecondsPerSecond;
}

function matches(prompt: ApprovalPrompt, request: ApprovalRequest): boolean {
  return (
    prompt.nonce === request.nonce &&
    prompt.challengeHash === request.challengeHash &&
    prompt.targetResource === request.targetResource &&
    prompt.impactScope === request.impactScope &&
    (prompt.riskLevel === "critical") === (request.riskLevel === RiskLevel.CRITICAL) &&
    prompt.expiresAtUnix === Number(request.expiresAtUnix) &&
    expiryMillis(prompt.expiresAtUnix) > Date.now() &&
    prompt.allowRememberForProject === request.allowRememberForProject
  );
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
  footer summary::-webkit-details-marker {display:none}
  footer details button:last-child {position:absolute; right:0; top:34px; z-index:2; text-align:left; width:min(280px,68vw); padding:12px; background:var(--card); color:var(--foreground); border:1px solid var(--border); box-shadow:0 6px 22px #0003}
  footer details.above button:last-child {top:auto; bottom:34px}
  footer>button:nth-child(2) {background:var(--foreground);color:var(--background)}
  footer:has(details)>button:nth-child(2) {border-radius:7px 0 0 7px}
  :host([data-layout="thread"]) button {font-size:12px; min-height:28px}
  button:disabled {opacity:.5;cursor:default}
  button:focus-visible {outline:2px solid var(--ring); outline-offset:2px}
`;

function renderChoice(prompt: Card, root: ShadowRoot) {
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
  if (!turn) {
    root.replaceChildren(style, target, actions);
    return;
  }
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = copy["approval.runTurn"];
  details.append(summary, target);
  root.replaceChildren(style, details, actions);
}

function attachMenu(
  actions: HTMLElement,
  menu: HTMLDetailsElement,
  toggle: HTMLElement,
  remember: HTMLButtonElement
) {
  const hint = document.createElement("small");
  toggle.setAttribute("aria-label", remember.textContent);
  hint.textContent = remember.title;
  remember.append(hint);
  menu.append(toggle, remember);
  remember.addEventListener("mousedown", (event) => event.preventDefault());
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    const bounds = toggle.getBoundingClientRect();
    menu.classList.toggle(
      "above",
      bounds.bottom + remember.offsetHeight + 8 > window.innerHeight &&
        bounds.top > remember.offsetHeight + 8
    );
  });
  menu.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && menu.contains(event.relatedTarget)) return;
    menu.open = false;
  });
  actions.append(menu);
}

function choiceButtons(prompt: Card, root: ShadowRoot, copy: typeof en, domain: boolean) {
  const actions = document.createElement("footer");
  let sent = false;
  const decide = (event: Event, choice: Scope) => {
    if (!event.isTrusted || !root.host.isConnected || !root.contains(actions)) return;
    if (Date.now() >= expiryMillis(prompt.expiresAtUnix) || sent) return;
    sent = true;
    if (event.currentTarget instanceof HTMLButtonElement)
      event.currentTarget.textContent = copy["approval.awaitingSignature"];
    for (const button of actions.querySelectorAll("button")) button.disabled = true;
    prompt.decide(choice);
  };
  const add = (choice: Scope, label: string, title = "") => {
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

export function createTauriApproval(tauri: Tauri) {
  const pending = new Map<string, Entry>();
  const roots = new WeakMap<HTMLElement, { root: ShadowRoot; card: Card }>();
  let observer: MutationObserver | undefined;

  function mountCards() {
    for (const host of document.querySelectorAll<HTMLElement>("[data-solir-approval]")) {
      const prompt = pending.get(host.dataset.solirApproval ?? "")?.card;
      const existing = roots.get(host);
      if (!prompt) {
        existing?.root.replaceChildren();
        continue;
      }
      if (existing?.card === prompt) continue;
      const root = existing?.root ?? host.attachShadow({ mode: "closed" });
      roots.set(host, { root, card: prompt });
      renderChoice(prompt, root);
    }
  }

  function update() {
    observer?.disconnect();
    mountCards();
    if (!pending.size) return;
    observer ??= new MutationObserver(mountCards);
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-solir-approval"],
    });
  }

  function close(id: string) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    entry.timer.cancel();
    entry.cancel?.();
    if (entry.card) update();
  }

  function observe(frame: Uint8Array): void {
    if (frame[0] === FRAME_KIND.RPC_REQ) {
      const rpc = fromBinary(RpcRequestSchema, frame.subarray(HEADER_BYTES));
      if (rpc.op === ClefOp.APPROVAL_REQUEST)
        register(fromBinary(ApprovalRequestSchema, rpc.payload));
      return;
    }
    if (!pending.size || frame[0] !== FRAME_KIND.SYNC_DELTA) return;
    const delta = fromBinary(SyncDeltaSchema, frame.subarray(HEADER_BYTES));
    if (delta.op !== SyncDeltaOp.APPROVAL_UPDATED) return;
    const record = fromBinary(ApprovalRecordSchema, delta.payload);
    if (record.status !== PbApprovalStatus.PENDING) close(record.approvalId);
  }

  function register(request: ApprovalRequest): void {
    const id = request.approvalId;
    const expiresAt = expiryMillis(request.expiresAtUnix);
    if (
      !id ||
      !request.nonce ||
      !request.challengeHash ||
      expiresAt <= Date.now() ||
      pending.has(id)
    )
      return;
    const timer = onExpiry(expiresAt, () => close(id));
    pending.set(id, { request, timer });
  }

  function authorize(value: unknown): Promise<unknown> {
    if (!value || typeof value !== "object") return Promise.reject(new Error("Invalid approval"));
    const prompt = value as ApprovalPrompt;
    const id = prompt.approvalId;
    const entry = pending.get(id);
    if (!entry || entry.card || !matches(prompt, entry.request))
      return Promise.reject(new Error("No matching pending approval"));
    const { request } = entry;
    return new Promise((resolve, reject) => {
      entry.cancel = () => reject(new Error("Approval closed"));
      entry.card = {
        ...prompt,
        domain: request.kind === ApprovalKind.DOMAIN_ACCESS,
        turn: request.kind === ApprovalKind.RUN_ACTION && id === "ap-" + request.runId,
        decide(scope) {
          if (pending.get(id) !== entry) return;
          entry.cancel = undefined;
          close(id);
          resolve(tauri.invoke("trust_authorize", { prompt, scope }));
        },
      };
      update();
    });
  }
  return { observe, authorize };
}
