import { searchLimits } from "../lib/searchLimits";
import { useEffect, type RefObject } from "react";
import type { ConversationFind, ConversationMatch } from "@solir/stave";
import {
  findBlockElement,
  scrollViewportToBlock,
  DETACH_STICK_BOTTOM_EVENT,
} from "./AutoScrollViewport";
import { useBlock, useDispatch, useSlice, useStaveGraph } from "./StaveContext";

export type ConversationViewport = RefObject<HTMLDivElement | null>;
import { highlightVisible, markMatch, sideSelector } from "./conversationHighlight";

const locateFrameBudget = 80;

function findShortcut(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey) return false;
  return (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f";
}

function allowShortcut(e: KeyboardEvent, side: boolean) {
  if (!findShortcut(e)) return false;
  const target = e.target;
  if (!(target instanceof Element)) return !side;
  if (target.closest('[role="dialog"], [role="menu"]')) return false;
  if (target.closest(sideSelector)) return side;
  return (
    !side &&
    !target.closest(
      '[data-workspace-pane],[data-testid="solir-split-workbench"],[data-testid="solir-full-workbench"]'
    )
  );
}

export function useFindCommands(sid: string, find: ConversationFind | undefined) {
  const dispatch = useDispatch();
  const { scheduler } = useStaveGraph();
  const side = useSlice((s) => Boolean(s.sessions.find((row) => row.id === sid)?.sideChat));
  useEffect(() => {
    if (!sid) return;
    const key = (e: KeyboardEvent) => {
      if (!allowShortcut(e, side)) return;
      e.preventDefault();
      void dispatch({ kind: "conversation.find", action: "open", sessionId: sid });
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [sid, dispatch, side]);
  useEffect(() => {
    if (find?.status !== "pending") return;
    const id = scheduler.schedule(
      "conversationFind",
      () => void dispatch({ kind: "conversation.find", action: "search", sessionId: sid })
    );
    return () => id.cancel();
  }, [scheduler, dispatch, sid, find]);
}

export function useSidebarHistory(query: string) {
  const dispatch = useDispatch();
  const { scheduler } = useStaveGraph();
  const blocked = useSlice(
    (s) => s.spotlightOpen || !s.connected || s.sidebarEnvFilter === "remote"
  );
  const enabled = !blocked && query.length >= searchLimits.minimumChars;
  const active = useSlice((s) => s.sessionSearchQuery === query);
  const busy = useSlice((s) => s.sessionSearchBusy);
  const results = useSlice((s) => s.sessionSearchHits);
  useEffect(() => {
    if (!enabled) return;
    const handle = scheduler.schedule(
      "sessionHistorySearch",
      () => void dispatch({ kind: "session.search", query, limit: searchLimits.suggestions })
    );
    return () => handle.cancel();
  }, [scheduler, dispatch, enabled, query]);
  if (!enabled) return { busy: false, results: [] };
  if (!active) return { busy: true, results: [] };
  return { busy, results };
}

function reveal(el: HTMLDivElement, hit: ConversationMatch, text: string) {
  el.dispatchEvent(new Event(DETACH_STICK_BOTTOM_EVENT));
  let remove: (() => void) | undefined;
  let frames = 0;
  let id = 0;
  const locate = () => {
    const row = findBlockElement(el, hit.blockId);
    if (row) {
      remove = markMatch(row, text, hit);
      return;
    }
    if (frames % 8 === 0) scrollViewportToBlock(el, hit.blockId, true);
    if (++frames < locateFrameBudget) id = requestAnimationFrame(locate);
  };
  id = requestAnimationFrame(locate);
  return () => {
    cancelAnimationFrame(id);
    remove?.();
  };
}

function staleEpoch(hit: ConversationMatch, epoch?: number) {
  return Boolean(hit.epoch && epoch && epoch !== hit.epoch);
}
function usePassiveHits(viewport: ConversationViewport, find?: ConversationFind) {
  const graph = useStaveGraph();
  useEffect(() => {
    const el = viewport.current;
    if (!el || find?.status !== "ready" || !find.hits.length) return;
    return highlightVisible(el, find.hits, graph.getState);
  }, [find?.status, find?.hits, graph, viewport]);
}
function loadingStatus(pending: boolean, failed?: boolean) {
  return { locating: pending, failed: Boolean(pending && failed) };
}

function blockText(block: ReturnType<typeof useBlock>) {
  if (!block) return "";
  return block.content || block.title || block.meta?.command || block.meta?.filePath || "";
}
function canPage(present: boolean, loading?: boolean, failed?: boolean) {
  return !present && !loading && !failed;
}

export function useFindLocation(viewport: ConversationViewport, find?: ConversationFind) {
  usePassiveHits(viewport, find);
  const dispatch = useDispatch();
  const { scheduler } = useStaveGraph();
  const sid = useSlice((s) => s.activeSessionId);
  const hit = find?.hits[find.index];
  const block = useBlock(hit?.blockId ?? "");
  const page = useSlice((s) => s.historyBySession[sid]);
  const epoch = useSlice((s) => s.sessions.find((row) => row.id === sid)?.epoch);
  const loading = useSlice((s) => s.loadingSessionIds[sid]);
  const present = block?.sessionId === sid;
  const canLoad = canPage(present, loading, page?.failed);
  const text = blockText(block);
  useEffect(() => {
    if (!hit || find?.status !== "ready") return;
    const stale = () =>
      void dispatch({
        kind: "conversation.find",
        action: "stale",
        sessionId: sid,
        blockId: hit.blockId,
      });
    if (staleEpoch(hit, epoch)) return stale();
    if (!canLoad) return;
    if (page && !page.cursor) return stale();
    void dispatch({
      kind: "session.loadBlocks",
      sessionId: sid,
      older: Boolean(page?.cursor),
      force: !page,
    });
  }, [hit, sid, dispatch, canLoad, page, epoch, find?.status]);
  useEffect(() => {
    if (!hit || !present || !viewport.current || find?.status !== "ready") return;
    return reveal(viewport.current, hit, text);
  }, [viewport, hit, present, text, find?.status]);
  useEffect(() => {
    if (!find?.jumpOnly || !present) return;
    const id = scheduler.schedule(
      "dismissJump",
      () => void dispatch({ kind: "conversation.find", action: "close", sessionId: sid })
    );
    return () => id.cancel();
  }, [scheduler, dispatch, find, present, sid]);
  return loadingStatus(Boolean(hit && !present), page?.failed);
}
