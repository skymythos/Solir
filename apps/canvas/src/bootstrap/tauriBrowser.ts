import type { BrowserSlotBridge } from "@solir/native-spec";

type Invoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

export function createTauriBrowser(invoke: Invoke): BrowserSlotBridge {
  let pending: Promise<unknown> = Promise.resolve();
  return {
    invoke(request) {
      pending = pending
        .then(() => invoke("browser_invoke", { request }))
        .catch((error: unknown) => ({ ok: false, error: String(error) }));
      return pending;
    },
    onEvent(callback) {
      const handleEvent = (event: Event) => {
        if (event instanceof CustomEvent) callback(event.detail);
      };
      window.addEventListener("solir:browser-event", handleEvent);
      return () => window.removeEventListener("solir:browser-event", handleEvent);
    },
  };
}
