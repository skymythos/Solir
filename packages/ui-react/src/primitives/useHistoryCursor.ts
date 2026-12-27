import { useCallback, useEffect, type RefObject } from "react";
import { useSlice, useDispatch } from "./StaveContext";
import { DETACH_STICK_BOTTOM_EVENT } from "./AutoScrollViewport";

const preloadDistance = 140;

export function useConversationHistory(sid: string) {
  const dispatch = useDispatch();
  const session = useSlice((s) => s.sessions.find((item) => item.id === sid));
  const page = useSlice((s) => s.historyBySession[sid]);
  const loading = useSlice((s) => s.loadingSessionIds[sid]);
  const ready = useSlice((s) => s.connected && s.runtimeMode === "live");
  useEffect(() => {
    if (!ready || !sid || !session?.eventCount || loading || page) return;
    void dispatch({ kind: "session.loadBlocks", sessionId: sid, force: true });
  }, [dispatch, ready, sid, session?.eventCount, loading, page]);
  return Boolean(loading || page?.failed || page?.cursor);
}

export function useHistoryCursor(viewportRef: RefObject<HTMLDivElement | null>, sid: string) {
  const dispatch = useDispatch();
  const page = useSlice((s) => s.historyBySession[sid]);
  const loading = useSlice((s) => s.loadingSessionIds[sid]);
  const load = useCallback(() => {
    if (loading) return;
    viewportRef.current?.dispatchEvent(new Event(DETACH_STICK_BOTTOM_EVENT));
    void dispatch({
      kind: "session.loadBlocks",
      sessionId: sid,
      older: Boolean(page?.cursor),
      force: !page?.cursor,
    });
  }, [viewportRef, loading, dispatch, page, sid]);
  useEffect(() => {
    const node = viewportRef.current;
    if (!node || !page?.cursor || page.failed || loading) return;
    let previous = node.scrollTop;
    const scroll = () => {
      const earlier = node.scrollTop < previous;
      previous = node.scrollTop;
      if (earlier && previous < preloadDistance && node.dataset.following === "false") load();
    };
    node.addEventListener("scroll", scroll, { passive: true });
    return () => node.removeEventListener("scroll", scroll);
  }, [viewportRef, load, page, loading]);
  return { load, page, loading };
}
