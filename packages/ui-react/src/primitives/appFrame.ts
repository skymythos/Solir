import { appChannel, readApp, type AppRequest, type AppSource } from "../lib/appProtocol";
import { useState, useEffect, useCallback } from "react";
import { useStaveGraph } from "./StaveContext";
import type { StreamBlock } from "@solir/protocol";

const appMethod = { solirAppReady: "solir/app-ready", solirAppMount: "solir/app-mount" } as const;

const offlinePolicy =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; media-src data: blob:; worker-src 'none'; form-action 'none'; base-uri 'none'";
function inlinePage(page: string) {
  return (
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    offlinePolicy +
    '">' +
    page
  );
}
export function useAppSource(block: StreamBlock) {
  const { clef } = useStaveGraph();
  const [source, load] = useState<AppSource | null>();
  const uri = block.meta?.attachmentUri;
  const id = block.sessionId;
  const prefix = "solir://attachments/" + id + "/";
  const digest = (uri?.startsWith(prefix) && uri.slice(prefix.length)) || "";
  const valid = /^[a-f0-9]{64}$/.test(digest);
  useEffect(() => {
    if (!valid) return;
    let active = true;
    void clef
      .readBlob(id, digest)
      .then((bytes) => {
        if (active) load(readApp(bytes));
      })
      .catch(() => {
        if (active) load(null);
      });
    return () => {
      active = false;
    };
  }, [clef, valid, digest, id]);
  if (!valid) return null;
  return source;
}

export function useAppFrame(source: AppSource, wide: boolean) {
  const { desktop, scheduler } = useStaveGraph();
  const [review, ask] = useState<AppRequest>();
  const [height, resize] = useState(244);
  const [status, show] = useState<"loading" | "ready" | "timeout">("loading");
  const mount = useCallback(
    (frame: HTMLIFrameElement | null) => {
      if (!frame) return;
      const host = frame.ownerDocument.defaultView;
      if (!host) return;
      const timer = scheduler.schedule("appHandshake", () => {
        detach();
        show("timeout");
      });
      const dark = host.matchMedia?.("(prefers-color-scheme: dark)").matches;
      const send = (body: object) => frame.contentWindow?.postMessage(body, "*");
      const channel = appChannel(
        source,
        {
          send,
          review: ask,
          resize,
          ready() {
            timer.cancel();
            show("ready");
          },
        },
        wide,
        (dark && "dark") || "light"
      );
      let waiting = Boolean(desktop.appFrame);
      const receive = (event: MessageEvent) => {
        if (event.source !== frame.contentWindow || event.origin !== "null") return;
        if (waiting) {
          if (event.data?.method !== appMethod.solirAppReady) return;
          waiting = false;
          send({ method: appMethod.solirAppMount, html: source.html });
          return;
        }
        channel.receive(event.data);
      };
      host.addEventListener("message", receive);
      if (desktop.appFrame) frame.src = desktop.appFrame;
      else frame.srcdoc = inlinePage(source.html);
      const detach = () => {
        timer.cancel();
        host.removeEventListener("message", receive);
        channel.close();
      };
      return detach;
    },
    [source, wide, desktop.appFrame, scheduler]
  );
  return { review, clear: () => ask(undefined), height, status, mount };
}
