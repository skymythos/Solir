import { parseThreadLink, type StaveObjectGraph } from "@solir/stave";
import { getTauriInternals } from "./tauriNativeModules";

export function attachThreadLinks(
  graph: Pick<StaveObjectGraph, "dispatcher">,
  ready: Promise<void>
) {
  const tauri = getTauriInternals();
  if (!tauri) return;
  let active = true;
  let requested = false;
  let reading = true;
  const consume = async () => {
    while (requested) {
      requested = false;
      const href = await tauri.invoke<unknown>("take_thread_link");
      if (!active || typeof href !== "string" || !parseThreadLink(href)) continue;
      await graph.dispatcher.dispatch({ kind: "conversation.open", href });
    }
  };
  const open = () => {
    requested = true;
    if (reading) return;
    reading = true;
    void consume()
      .catch((error: unknown) => {
        console.error("Unable to open conversation", error);
      })
      .finally(() => {
        reading = false;
        if (active && requested) open();
      });
  };
  window.addEventListener("solir:thread-link", open);
  void ready
    .then(() => {
      reading = false;
      if (active) open();
    })
    .catch((error: unknown) => {
      console.error("Unable to start conversation links", error);
    });
  return () => {
    active = false;
    requested = false;
    window.removeEventListener("solir:thread-link", open);
  };
}
