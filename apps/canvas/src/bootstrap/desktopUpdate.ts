import type { DesktopUpdateHost, DesktopUpdateStatus } from "@solir/ui-react";
import { getTauriInternals } from "./tauriNativeModules";

const hidden: DesktopUpdateStatus = { state: "hidden", version: "", notes: [] };

export function desktopUpdateHost(search: string): DesktopUpdateHost | null {
  const params = new URLSearchParams(search);
  if (params.get("detached") === "1" || params.get("overlay") === "1") return null;
  const tauri = getTauriInternals();
  if (!tauri) return null;

  const listeners = new Set<() => void>();
  let status = hidden;
  let revision = 0;
  const refresh = async () => {
    const read = ++revision;
    const next = await tauri
      .invoke<DesktopUpdateStatus>("desktop_update_status")
      .catch(() => hidden);
    if (revision !== read) return;
    status = next;
    for (const notify of listeners) notify();
  };

  return {
    getSnapshot: () => status,
    subscribe(notify) {
      listeners.add(notify);
      if (listeners.size === 1) {
        window.addEventListener("solir:desktop-update", refresh);
        void refresh();
      }
      return () => {
        listeners.delete(notify);
        if (listeners.size) return;
        window.removeEventListener("solir:desktop-update", refresh);
        revision++;
        status = hidden;
      };
    },
    retry: () => tauri.invoke<void>("retry_desktop_update").finally(refresh),
    install: (version) => tauri.invoke<void>("install_staged_update", { version }).finally(refresh),
  };
}
