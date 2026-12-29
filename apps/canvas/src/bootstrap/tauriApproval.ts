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
import { expiryMillis, renderChoice, type ApprovalCardPrompt } from "./tauriApprovalCard";

type Entry = {
  request: ApprovalRequest;
  timer: ScheduledHandle;
  card?: ApprovalCardPrompt;
  cancel?: () => void;
};
type Tauri = { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
const HEADER_BYTES = 5;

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

export function createTauriApproval(tauri: Tauri) {
  const pending = new Map<string, Entry>();
  const roots = new WeakMap<HTMLElement, { root: ShadowRoot; card: ApprovalCardPrompt }>();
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
