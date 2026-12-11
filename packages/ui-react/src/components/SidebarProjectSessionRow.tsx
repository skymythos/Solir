import { Archive, Loader2, ShieldAlert, Trash2 } from "lucide-react";
import type { SessionSummary } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch } from "../primitives/StaveContext";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";

function rowToneClass(isActive: boolean): string {
  if (isActive) {
    return "bg-accent font-medium text-foreground";
  }
  return "text-muted-foreground hover:bg-secondary/65 hover:text-foreground";
}

export function SidebarProjectSessionRow({
  sess,
  isActive,
  unreadCount,
  isStreaming,
  hasPendingApproval,
}: {
  sess: SessionSummary;
  isActive: boolean;
  unreadCount: number;
  isStreaming: boolean;
  hasPendingApproval: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "group relative flex h-7 w-full items-center rounded-md transition-colors",
            rowToneClass(isActive)
          )}
        >
          <button
            type="button"
            onClick={() => void dispatch({ kind: "session.select", sessionId: sess.id })}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-between gap-1.5 px-2 text-left text-[12px]"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              {unreadCount > 0 && (
                <span
                  aria-label={t("ade.unreadBadge")}
                  data-testid={`solir-session-unread-${sess.id}`}
                  className="size-1.5 shrink-0 rounded-full bg-primary"
                />
              )}
              {isStreaming && (
                <Loader2
                  aria-label={t("ade.streamingBadge")}
                  data-testid={`solir-session-spinner-${sess.id}`}
                  className="size-3 shrink-0 animate-spin text-primary"
                />
              )}
              <span className="truncate">{sess.title}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {hasPendingApproval && (
                <span
                  aria-label={t("ade.approvalNeededBadge")}
                  data-testid={`solir-session-approval-${sess.id}`}
                  className="inline-flex items-center gap-0.5 rounded-full bg-[var(--warn)]/18 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-[var(--warn)]"
                >
                  <ShieldAlert className="size-2.5" />
                </span>
              )}
              <span className="font-mono text-[9.5px] text-muted-foreground">{sess.cli}</span>
            </span>
          </button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={() => void dispatch({ kind: "session.select", sessionId: sess.id })}
        >
          {t("sidebar.openChat")}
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
