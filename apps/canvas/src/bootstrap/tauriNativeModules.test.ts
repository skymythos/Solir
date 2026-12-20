import { afterEach, describe, expect, it, vi } from "vitest";
import { createHostNativeModules, isTauriDesktopHost } from "./tauriNativeModules";

interface MockTauriWindow {
  solirHost?: string;
  solirPlatform?: string;
  __TAURI_INTERNALS__?: {
    invoke: (cmd: string, args?: unknown) => Promise<unknown>;
  };
}

afterEach(() => {
  const win = window as unknown as MockTauriWindow;
  delete win.solirHost;
  delete win.solirPlatform;
  delete win["__TAURI_INTERNALS__"];
  delete document.documentElement.dataset.solirHost;
  delete document.documentElement.dataset.solirImmersive;
});

describe("tauriNativeModules", () => {
  it("detects Tauri 2 desktop host and routes trust + link IPC", async () => {
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === "trust_public_key") return "deadbeef";
      if (cmd === "trust_authorize") {
        return {
          grantScope: "once",
          publicKeyHex: "deadbeef",
          signatureHex: "0011",
          actor: "Tauri Host",
        };
      }
      return undefined;
    });

    const win = window as unknown as MockTauriWindow;
    win.solirHost = "tauri-2";
    win.solirPlatform = "macos";
    win["__TAURI_INTERNALS__"] = { invoke };

    expect(isTauriDesktopHost()).toBe(true);
    const modules = createHostNativeModules();
    expect(document.documentElement.dataset.solirHost).toBe("tauri-2");
    expect(document.documentElement.dataset.solirImmersive).toBe("macos");

    expect(await modules.trust.publicKey()).toBe("deadbeef");
    const decision = await modules.trust.authorize({
      approvalId: "ap-1",
      challengeHash: "hash-1",
      nonce: "nonce-1",
      riskLevel: "low",
      textKeyIndex: 0,
      textArgs: [],
      targetResource: "workspace",
      impactScope: "workspace",
      allowRememberForProject: false,
      expiresAtUnix: 2_000_000_000,
    });
    expect(decision.grantScope).toBe("once");
    expect(decision.publicKeyHex).toBe("deadbeef");

    const frame = new Uint8Array([0x10, 0, 0, 0, 0]).buffer;
    await modules.link.send(frame);
    expect(invoke).toHaveBeenCalledWith("link_send_raw", frame);
  });
});
