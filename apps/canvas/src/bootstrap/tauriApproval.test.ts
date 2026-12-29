import { describe, it, expect, vi } from "vite-plus/test";
import {
  ApprovalRequestSchema,
  ApprovalRecordSchema,
  ClefOp,
  create,
  encodeProtoFrame,
  FRAME_KIND,
  PbApprovalStatus,
  RiskLevel,
  RpcRequestSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  toBinary,
} from "@solir/protocol";
import { createTauriApproval } from "./tauriApproval";

function request(id: string, allowRememberForProject = false) {
  const prompt = {
    approvalId: id,
    targetResource: "src/example.ts",
    impactScope: "Edit one file",
    riskLevel: "high" as const,
    textArgs: [],
    textKeyIndex: 0,
    nonce: "nonce-" + id,
    challengeHash: "hash-" + id,
    allowRememberForProject,
    expiresAtUnix: Math.floor(Date.now() / 1000) + 30,
  };
  const approval = create(ApprovalRequestSchema, {
    ...prompt,
    expiresAtUnix: BigInt(prompt.expiresAtUnix),
    riskLevel: RiskLevel.HIGH,
  });
  const frame = encodeProtoFrame(FRAME_KIND.RPC_REQ, RpcRequestSchema, {
    op: ClefOp.APPROVAL_REQUEST,
    reqId: id,
    payload: toBinary(ApprovalRequestSchema, approval),
  });
  return { frame, prompt };
}

function cancel(id: string) {
  return encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
    op: SyncDeltaOp.APPROVAL_UPDATED,
    payload: toBinary(
      ApprovalRecordSchema,
      create(ApprovalRecordSchema, {
        approvalId: id,
        status: PbApprovalStatus.REJECTED,
      })
    ),
  });
}

describe("Tauri approval cards", () => {
  it("rejects unmatched, changed, duplicate and resolved requests before requesting a signature", async () => {
    const invoke = vi.fn();
    const cards = createTauriApproval({ invoke });
    const { frame, prompt } = request("edit");
    await expect(cards.authorize(prompt)).rejects.toThrow();
    cards.observe(frame);
    for (const changed of [
      { nonce: "other" },
      { impactScope: "other" },
      { riskLevel: "critical" },
      { allowRememberForProject: true },
    ])
      await expect(cards.authorize({ ...prompt, ...changed })).rejects.toThrow();
    const answer = cards.authorize(prompt);
    await expect(cards.authorize(prompt)).rejects.toThrow();
    cards.observe(cancel("edit"));
    await expect(answer).rejects.toThrow("Approval closed");
    await expect(cards.authorize(prompt)).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "mounts scoped choices in a closed root and ignores scripted clicks, remember=%s",
    async (remember) => {
      const invoke = vi.fn();
      const cards = createTauriApproval({ invoke });
      const { frame, prompt } = request("write", remember);
      const host = document.createElement("div");
      const attach = vi.spyOn(host, "attachShadow");
      host.dataset.solirApproval = prompt.approvalId;
      cards.observe(frame);
      const answer = cards.authorize(prompt);
      document.body.append(host);
      await Promise.resolve();
      expect(attach).toHaveBeenCalledWith({ mode: "closed" });
      const root = attach.mock.results[0]?.value;
      if (!(root instanceof ShadowRoot)) throw new Error("Missing approval controls");
      expect(root.querySelector("section")?.textContent).toContain(prompt.targetResource);
      const menu = root.querySelector("details");
      expect(Boolean(menu)).toBe(remember);
      if (menu) {
        expect(menu.open).toBe(false);
        menu.open = true;
        menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        expect(menu.open).toBe(false);
        expect(invoke).not.toHaveBeenCalled();
      }
      const buttons = root.querySelectorAll("button");
      expect(buttons.length).toBe(2 + Number(remember));
      for (const button of buttons) button.click();
      expect(invoke).not.toHaveBeenCalled();
      cards.observe(cancel("write"));
      await expect(answer).rejects.toThrow("Approval closed");
      expect(root.childNodes).toHaveLength(0);
      host.remove();
    }
  );

  it("retires expired requests without a signature", async () => {
    vi.useFakeTimers();
    try {
      const invoke = vi.fn();
      const cards = createTauriApproval({ invoke });
      const { frame, prompt } = request("expire");
      cards.observe(frame);
      const answer = cards.authorize(prompt);
      vi.advanceTimersByTime(31000);
      await expect(answer).rejects.toThrow("Approval closed");
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("flips the remember menu upward when clipped by a scroll container or composer dock", async () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    const invoke = vi.fn();
    const cards = createTauriApproval({ invoke });
    const { frame, prompt } = request("domain-clip", true);
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    scroller.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 240, y: 52, width: 960, height: 696 });
    const host = document.createElement("div");
    const attach = vi.spyOn(host, "attachShadow");
    host.dataset.solirApproval = prompt.approvalId;
    scroller.append(host);
    cards.observe(frame);
    const answer = cards.authorize(prompt);
    document.body.append(scroller);
    await Promise.resolve();
    try {
      const root = attach.mock.results[0]?.value;
      if (!(root instanceof ShadowRoot)) throw new Error("Missing approval controls");
      const menu = root.querySelector("details");
      const toggle = root.querySelector("summary");
      const remember = menu?.querySelector("button");
      if (!menu || !toggle || !remember) throw new Error("Missing remember menu elements");
      remember.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 620, y: 730, width: 280, height: 76 });
      toggle.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 876, y: 696, width: 24, height: 28 });
      menu.open = true;
      menu.dispatchEvent(new Event("toggle"));
      expect(menu.classList.contains("above")).toBe(true);

      menu.open = false;
      toggle.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 876, y: 112, width: 24, height: 28 });
      menu.open = true;
      menu.dispatchEvent(new Event("toggle"));
      expect(menu.classList.contains("above")).toBe(false);

      scroller.style.overflowY = "visible";
      const composer = document.createElement("div");
      composer.className = "solir-composer-glass";
      composer.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 280, y: 754, width: 720, height: 128 });
      document.body.append(composer);
      try {
        menu.open = false;
        toggle.getBoundingClientRect = () =>
          DOMRect.fromRect({ x: 876, y: 706, width: 24, height: 28 });
        menu.open = true;
        menu.dispatchEvent(new Event("toggle"));
        expect(menu.classList.contains("above")).toBe(true);
      } finally {
        composer.remove();
      }
      const styleText = root.querySelector("style")?.textContent ?? "";
      expect(styleText).toContain("footer details button:last-child:hover {opacity:1;");
    } finally {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: originalHeight });
      cards.observe(cancel("domain-clip"));
      await expect(answer).rejects.toThrow("Approval closed");
      scroller.remove();
    }
  });
});
