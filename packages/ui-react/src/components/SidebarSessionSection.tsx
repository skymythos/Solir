import { useTranslation } from "react-i18next";
import { Archive, Pin, PinOff, Trash2 } from "lucide-react";
import type { SessionSummary } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";

function sessionRowClass(isActive: boolean): string {
  if (isActive) {
    return "bg-foreground/[0.08] font-medium text-foreground";
  }
  return "text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground";
}

function filterQuickSessions(
  sessions: readonly SessionSummary[],
  query: string,
  includeProjectSessions: boolean
): readonly SessionSummary[] {
  const filtered = sessions.filter((s) => {
    if (s.archived || s.executionEnv === "remote") return false;
    if (!includeProjectSessions && s.projectId) return false;
    if (!query) return true;
    return s.title.toLowerCase().includes(query) || s.cli.toLowerCase().includes(query);
  });
  return filtered.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function PinActionIcon({ pinned }: { readonly pinned: boolean }) {
  if (pinned) return <PinOff className="size-3.5" />;
  return <Pin className="size-3.5" />;
}

function pinActionLabelKey(pinned: boolean): "sidebar.unpinThread" | "sidebar.pinThread" {
  if (pinned) return "sidebar.unpinThread";
  return "sidebar.pinThread";
}

function SidebarQuickSessionItem({
  sess,
  isActive,
  hasUnread,
}: {
  sess: SessionSummary;
  isActive: boolean;
  hasUnread: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const isPinned = Boolean(sess.pinned);

  const selectSession = () => {
    void dispatch({ kind: "session.select", sessionId: sess.id });
    void dispatch({ kind: "attention.ackSession", sessionId: sess.id });
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "group relative flex h-8 w-full items-center rounded-[9px] transition-colors",
            sessionRowClass(isActive)
          )}
        >
          <button
            type="button"
            onClick={selectSession}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 pr-7 pl-2.5 text-left text-[13px]"
          >
            {hasUnread && <span className="size-1.5 shrink-0 rounded-full bg-primary" />}
            <span className="min-w-0 truncate">{sess.title}</span>
          </button>
          <button
            type="button"
            aria-label={t("sidebar.archiveChat")}
            title={t("sidebar.archiveChat")}
            onClick={() =>
              void dispatch({ kind: "session.setArchived", sessionId: sess.id, archived: true })
            }
            className="pointer-events-none absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-foreground/[0.08] hover:text-foreground"
          >
            <Archive className="size-3" />
          </button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={selectSession}>{t("sidebar.openChat")}</ContextMenuItem>
        <ContextMenuItem
          onSelect={() =>
            void dispatch({
              kind: "session.setPinned",
              sessionId: sess.id,
              pinned: !isPinned,
            })
          }
        >
          <PinActionIcon pinned={isPinned} />
          {t(pinActionLabelKey(isPinned))}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() =>
            void dispatch({ kind: "session.setArchived", sessionId: sess.id, archived: true })
          }
        >
          <Archive className="size-3.5" />
          {t("sidebar.archiveChat")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          className="text-destructive focus:text-destructive"
          onSelect={() => void dispatch({ kind: "session.delete", sessionId: sess.id })}
        >
          <Trash2 className="size-3.5" />
          {t("sidebar.deleteChat")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function SidebarSessionSection({
  query,
  includeProjectSessions,
}: {
  query: string;
  includeProjectSessions: boolean;
}) {
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const activeTab = useSlice((s) => s.activeTab);
  const sessions = useSlice((s) => s.sessions);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const unreadBySession = useSlice((s) => s.unreadBySession);
  const filtered = filterQuickSessions(sessions, query, includeProjectSessions);

  return (
    <section aria-label={t("sidebar.quickChats")}>
      <div className="mb-1 flex items-center justify-between px-2.5">
        <span className="text-[11.5px] font-medium text-muted-foreground/80">
          {t("sidebar.quickChats")}
        </span>
      </div>
      <div className="space-y-0.5">
        {filtered.map((sess) => (
          <SidebarQuickSessionItem
            key={sess.id}
            sess={sess}
            isActive={activeTab === "chat" && sess.id === activeSessionId}
            hasUnread={Boolean(unreadBySession[sess.id])}
          />
        ))}
        {filtered.length === 0 && (
          <div className="px-2.5 py-1.5 text-[12px] text-muted-foreground/75">
            {tNat("native:sidebar.noChatsYet")}
          </div>
        )}
      </div>
    </section>
  );
}
