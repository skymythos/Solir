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
});
