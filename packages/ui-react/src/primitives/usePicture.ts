import { useEffect, useState } from "react";
import { useSlice, useStaveGraph } from "./StaveContext";
import { pictureUri, type GalleryImage } from "../lib/imageMarkup";

export function usePicture({ sessionId, path }: GalleryImage) {
  const { clef } = useStaveGraph();
  const preview = useSlice((s) => s.composerPreviews.get(path));
  const saved = useSlice((s) => s.pendingAttachments.get(path)?.markup);
  const [request, attempt] = useState(0);
  const [loaded, set] = useState<{ path: string; request: number; url?: string }>();
  const prefix = "solir://attachments/" + sessionId + "/";
  const digest = path.slice(prefix.length);
  const remote = Boolean(sessionId && path.startsWith(prefix) && /^[a-f0-9]{64}$/.test(digest));
  useEffect(() => {
    if (!remote || !sessionId || preview) return;
    let active = true;
    void clef
      .readBlob(sessionId, digest)
      .then((bytes) => {
        if (active) set({ path, request, url: pictureUri(bytes) });
      })
      .catch(() => {
        if (active) set({ path, request });
      });
    return () => {
      active = false;
    };
  }, [clef, digest, remote, sessionId, path, request, preview]);
  const current = matchingPicture(loaded, path, request);
  const url = preview || current?.url;
  return {
    url,
    saved,
    failed: !url && (!remote || Boolean(current)),
    retry: () => attempt((n) => n + 1),
  };
}
function matchingPicture(
  loaded: { path: string; request: number; url?: string } | undefined,
  path: string,
  request: number
) {
  if (loaded?.path === path && loaded.request === request) return loaded;
  return undefined;
}
