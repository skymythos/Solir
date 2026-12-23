import type { SpotlightItem, SpotlightModelInput } from "./SpotlightCommandTypes";

export function sideChatActions(input: SpotlightModelInput): readonly SpotlightItem[] {
  const parent = input.sessions.find((s) => s.id === input.activeSessionId);
  if (
    !parent ||
    parent.archived ||
    parent.sshHostId ||
    parent.executionEnv === "remote" ||
    parent.sideChat
  )
    return [];
  const items: SpotlightItem[] = [
    {
      id: "action-open-side",
      group: "actions",
      icon: "session",
      title: input.t("sidechat.start"),
      keywords: ["open", "new", "side", "chat"],
      action: { kind: "action.openSideChat" },
    },
  ];
  const tabs = input.workspaceTabs.filter(
    (tab) =>
      tab.kind === "sidechat" &&
      tab.targetId &&
      input.sessions.some(
        (s) => s.id === tab.targetId && !s.archived && s.sideChat && s.parentSessionId === parent.id
      )
  );
  const tab = tabs.find((x) => x.id === input.activeWorkspaceTabId) ?? tabs[0];
  if (!tab) return items;
  items.push({
    id: "action-focus-side",
    group: "actions",
    icon: "session",
    title: input.t("sidechat.focus"),
    keywords: ["side", "chat", "focus"],
    action: { kind: "action.focusSideChat", tabId: tab.id },
  });
  if (tab.id === input.activeWorkspaceTabId)
    items.push({
      id: "action-switch-focus",
      group: "actions",
      icon: "session",
      title: input.t("sidechat.switchFocus"),
      keywords: ["side", "chat", "toggle", "switch", "focus"],
      action: { kind: "action.toggleChatFocus" },
    });
  return items;
}
