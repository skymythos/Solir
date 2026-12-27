import { describe, expect, it, vi } from "vite-plus/test";
import { createTauriBrowser } from "./tauriBrowser";

describe("Tauri browser slot", () => {
  it("serializes activation and bounds updates and recovers from failed navigation", async () => {
    const commands: string[] = [];
    let release: (() => void) | undefined;
    const opening = new Promise<void>((resolve) => {
      release = resolve;
    });
    const invoke = vi.fn(async (command: string, args: Record<string, unknown>) => {
      expect(command).toBe("browser_invoke");
      const request = args.request as Record<string, string>;
      commands.push(String(request.op));
      if (request.op === "activateTab") await opening;
      if (request.op === "navigate") throw new Error("blocked");
      return { ok: true };
    });
    const browser = createTauriBrowser(invoke);
    const activate = browser.invoke({ op: "activateTab", tabId: "one" });
    const navigate = browser.invoke({ op: "navigate", tabId: "one", url: "file:///" });
    const bounds = { x: 10, y: 20, width: 340, height: 640 };
    const resize = browser.invoke({ op: "setBounds", bounds });
    await Promise.resolve();
    expect(commands).toEqual(["activateTab"]);
    release?.();
    await activate;
    expect(await navigate).toEqual({ ok: false, error: "Error: blocked" });
    expect(await resize).toEqual({ ok: true });
    expect(commands).toEqual(["activateTab", "navigate", "setBounds"]);
    expect(invoke).toHaveBeenLastCalledWith("browser_invoke", {
      request: { op: "setBounds", bounds },
    });
  });

  it("forwards native browser events until Stave disposes its subscription", () => {
    const browser = createTauriBrowser(vi.fn());
    const onEvent = vi.fn();
    const unsubscribe = browser.onEvent(onEvent);
    const detail = { type: "title", tabId: "one", title: "Preview" };
    window.dispatchEvent(new CustomEvent("solir:browser-event", { detail }));
    unsubscribe();
    window.dispatchEvent(new CustomEvent("solir:browser-event", { detail }));
    expect(onEvent).toHaveBeenCalledExactlyOnceWith(detail);
  });
});
