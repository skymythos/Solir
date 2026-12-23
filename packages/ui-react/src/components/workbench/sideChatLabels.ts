import { useMemo } from "react";
import type { SessionSummary } from "@solir/protocol";
import type { WorkspaceTabDescriptor } from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";

type Chat = Pick<SessionSummary, "id" | "title" | "updatedAt">;
function customTitles(tabs: readonly WorkspaceTabDescriptor[]) {
  const titles = new Map<string, string>();
  for (const tab of tabs) {
    if (tab.kind === "sidechat" && tab.targetId && tab.customTitle)
      titles.set(tab.targetId, tab.customTitle);
  }
  return titles;
}

export function sideChatLabels(
  chats: readonly Chat[],
  tabs: readonly WorkspaceTabDescriptor[],
  t: TranslateFn
) {
  const titles = customTitles(tabs);
  const unnamed: Chat[] = [];
  for (const chat of chats) {
    if (titles.has(chat.id)) continue;
    if (!chat.title || chat.title === "New Chat") unnamed.push(chat);
    else titles.set(chat.id, chat.title);
  }
  const taken = new Set(titles.values());
  let index = 0;
  function next() {
    index++;
    if (index === 1) return t("tabs.sideChat");
    const title = t("sidechat.numbered", { index });
    if (title === "sidechat.numbered") return t("tabs.sideChat") + " " + index;
    return title;
  }
  const order = unnamed.toSorted(
    (a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || a.id.localeCompare(b.id)
  );
  for (const chat of order) {
    let label = next();
    while (taken.has(label) && index <= chats.length + tabs.length) label = next();
    titles.set(chat.id, label);
  }
  return new Map(chats.map((chat) => [chat.id, titles.get(chat.id) || t("tabs.sideChat")]));
}

export function useSideChatLabels() {
  const { t } = useI18n();
  const sessions = useSlice((s) => s.sessions);
  const parent = useSlice((s) => s.activeSessionId);
  const tabs = useSlice((s) => s.workspaceTabs);
  return useMemo(
    () =>
      sideChatLabels(
        sessions.filter(
          (item) => item.sideChat && !item.archived && item.parentSessionId === parent
        ),
        tabs,
        t
      ),
    [sessions, parent, tabs, t]
  );
}
