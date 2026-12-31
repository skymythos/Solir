import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { renderChoice, type ApprovalCardPrompt } from "./tauriApprovalCard";
import en from "../../../../packages/i18n/locales/en-US/native.json";

function choice(options: Partial<ApprovalCardPrompt> = {}, layout = "overview") {
  const host = document.createElement("div");
  host.dataset.layout = layout;
  const label = document.createElement("span");
  label.slot = "location";
  label.textContent = "Docs · main";
  host.append("Untrusted replacement", label);
  document.body.append(host);
  onTestFinished(() => host.remove());
  const root = host.attachShadow({ mode: "closed" });
  const prompt: ApprovalCardPrompt = {
    approvalId: "docs-check",
    targetResource: "make docs-check",
    impactScope: "Docs workspace",
    riskLevel: "high",
    nonce: "nonce",
    challengeHash: "challenge",
    textKeyIndex: 0,
    textArgs: [],
    expiresAtUnix: Math.floor(Date.now() / 1000) + 30,
    allowRememberForProject: false,
    domain: false,
    turn: false,
    decide: vi.fn(),
    ...options,
  };
  renderChoice(prompt, root);
  return { host, root, prompt, label };
}

it("projects only the Overview location beside host-owned actions, without accepting synthetic input", () => {
  const { root, host, label, prompt } = choice();
  expect(host.shadowRoot).toBeNull();
  expect(root.querySelector("slot")?.assignedNodes()).toEqual([label]);
  expect(root.querySelector("section")?.firstChild?.textContent).toBe(prompt.targetResource);
  expect(root.querySelector("section small")?.textContent).toBe(prompt.impactScope);
  expect(root.querySelector("details")).toBeNull();
  const buttons = root.querySelectorAll("button");
  expect(Array.from(buttons, (button) => button.textContent)).toEqual([
    en["approval.rejectButton"],
    en["approval.approveButton"],
  ]);
  for (const button of buttons) button.click();
  expect(prompt.decide).not.toHaveBeenCalled();
});

it.each([true, false])("keeps the authorized remember hint for domain=%s", (domain) => {
  const { root, prompt } = choice({ domain, allowRememberForProject: true });
  const menu = root.querySelector<HTMLDetailsElement>("footer details");
  expect(menu?.open).toBe(false);
  let hint = en["approval.rememberHint"];
  if (domain) {
    hint = en["approval.hostHint"];
    expect(root.querySelector("section")?.textContent).toContain(en["approval.network"]);
  }
  expect(menu?.querySelector("button small")?.textContent).toBe(hint);
  expect(root.querySelectorAll("button")).toHaveLength(3);
  expect(prompt.decide).not.toHaveBeenCalled();
});

it("leaves thread prompts and their turn disclosures independent of the Overview location", () => {
  const { root, prompt } = choice({ turn: true }, "thread");
  expect(root.querySelector("slot")).toBeNull();
  expect(root.querySelector("details summary")?.textContent).toBe(en["approval.runTurn"]);
  expect(root.querySelector("details section")?.textContent).toBe(prompt.targetResource);
  expect(root.querySelector("details")?.open).toBe(false);
});
