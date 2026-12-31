import { ThreadMenuItems } from "../ThreadMenuItems";
import { useSidebarMinute, elapsedLabel, moveSidebarFocus } from "./useSidebarGroups";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Archive, CircleHelp, Ellipsis, GitBranch, LoaderCircle, Pin, PinOff } from "lucide-react";
import type { SessionSummary } from "@solir/protocol";
import { sidebarDelivery } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { formatThreadRuntimeBadge } from "../../lib/threadOverviewModel";

const threadShortcutCount = 9;

type Source = "pinned" | "recent" | "project" | "remote";
interface RowProps {
  readonly sess: SessionSummary;
  readonly source: Source;
  readonly index?: number;
  readonly pending?: boolean;
}

export const SearchResultSelection = createContext<(() => void) | undefined>(undefined);

const Clock = createContext(0);

export function SidebarClock({ children }: { children: ReactNode }) {
  const minute = useSidebarMinute();
  return <Clock.Provider value={minute}>{children}</Clock.Provider>;
}

function ThreadTime({ updatedAt }: { updatedAt: string }) {
  const { t } = useI18n();
  const now = useContext(Clock);
  const minutes = now - Math.floor(Date.parse(updatedAt) / 60_000);
  if (!now || !Number.isFinite(minutes)) return null;
  return (
    <time
      aria-hidden
      dateTime={updatedAt}
      className="text-right text-[11px] font-normal tabular-nums text-muted-foreground group-has-[[data-state=open]]:invisible group-hover:invisible group-focus-within:invisible [@media(hover:none)]:invisible"
    >
      {elapsedLabel(minutes, t)}
    </time>
  );
}

export function useThreadActivity({ sess, pending, source }: RowProps) {
  const { t } = useI18n();
  const running = useSlice((s) => Boolean(s.streamingBySession[sess.id]));
  const unread = useSlice((s) => s.unreadBySession[sess.id] ?? 0);
  const waiting = useSlice((s) => Boolean(s.pendingUserInputBySession[sess.id]));
  const delivery = useSlice((s) => sidebarDelivery(sess, s));
  if (pending || sess.pendingApproval || delivery === "waiting_approval")
    return {
      label: "",
      tone: "text-[var(--warn)]",
      icon: (
        <span
          aria-label={t("ade.approvalNeededBadge")}
          title={t("ade.approvalNeededBadge")}
          data-testid={`solir-${source}-approval-${sess.id}`}
          className="size-1.5 rounded-full bg-current"
        />
      ),
    };
  if (waiting)
    return {
      label: t("sidebar.needsReply"),
      tone: "text-amber-700 dark:text-amber-400",
      icon: <CircleHelp className="size-3.5" />,
    };
  const problem = deliveryLabel(delivery);
  if (problem)
    return {
      label: t(problem),
      tone: "text-amber-700 dark:text-amber-400",
      icon: <CircleHelp className="size-3.5" />,
    };
  if (running || delivery === "running")
    return {
      label: t("ade.streamingBadge"),
      tone: "text-teal-700 dark:text-teal-400",
      icon: <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />,
    };
  if (unread > 0)
    return {
      label: t("ade.unreadBadge"),
      tone: "text-blue-600 dark:text-blue-400",
      icon: (
        <span
          data-testid={`solir-${source}-unread-${sess.id}`}
          className="size-1.5 rounded-full bg-blue-500"
        />
      ),
    };
  return null;
}

function deliveryLabel(status: ReturnType<typeof sidebarDelivery>) {
  if (status === "stopping") return "thread.stopping";
  if (status === "inspect") return "threads.inspect";
  if (status === "no_changes") return "threads.noChanges";
  if (status === "failed") return "threads.failed";
  if (status === "interrupted") return "threads.interrupted";
}

function RowOptions({ sess, select }: { sess: SessionSummary; select: () => void }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const sessionId = sess.id;
  let pinLabel = t("sidebar.pinThread");
  let PinIcon = Pin;
  if (sess.pinned) {
    pinLabel = t("sidebar.unpinThread");
    PinIcon = PinOff;
  }
  return (
    <>
      <DropdownMenuItem onSelect={select}>{t("sidebar.openChat")}</DropdownMenuItem>
      <DropdownMenuItem
        onSelect={() =>
          void dispatch({ kind: "session.setPinned", sessionId, pinned: !sess.pinned })
        }
      >
        <PinIcon className="size-3.5" />
        {pinLabel}
      </DropdownMenuItem>

      <ThreadMenuItems session={sess} />
      {sess.executionEnv !== "remote" && (
        <>
          <DropdownMenuItem
            onSelect={() =>
              void dispatch({ kind: "session.setArchived", sessionId, archived: true })
            }
          >
            <Archive className="size-3.5" />
            {t("sidebar.archiveChat")}
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

function SessionLabel(props: RowProps & { shortcut: boolean }) {
  const { sess, source, shortcut } = props;
  const { t } = useI18n();
  const activity = useThreadActivity(props);
  const branch = sess.worktreeMode === "worktree" && <GitBranch className="size-3.5" />;
  const nested = source === "project" || source === "remote";
  return (
    <>
      <span
        className={cn(
          "flex shrink-0 items-center justify-center",
          nested && "w-4",
          activity?.tone ?? "text-muted-foreground",
          !nested && "empty:hidden"
        )}
      >
        {activity?.icon ?? branch}
      </span>
      <span className="min-w-0 flex-1 truncate">{sess.title || t("sidebar.newChat")}</span>
      {renderActivity(activity, shortcut, sess.updatedAt)}
    </>
  );
}

export function SidebarSessionRow(props: RowProps) {
  const { sess, source, index } = props;
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const finishSearch = useContext(SearchResultSelection);
  const shortcut = index !== undefined && index < threadShortcutCount;
  const fromPinned = source === "pinned";
  const active = useSlice(
    (s) =>
      s.activeTab === "chat" &&
      !s.projectOverview &&
      s.activeSessionId === sess.id &&
      fromPinned === Boolean(sess.pinned && s.sidebarPinnedSessionId === sess.id)
  );
  const select = () => {
    void dispatch({ kind: "session.select", sessionId: sess.id, fromPinned });
    void dispatch({ kind: "attention.ackSession", sessionId: sess.id });
    finishSearch?.();
  };
  const runtime = formatThreadRuntimeBadge(sess.cli, sess.model, sess.effort);
  return (
    <div
      className={cn(
        "group relative flex h-[31px] w-full min-w-0 items-center rounded-[10px] text-[13.5px] transition-colors",
        active && "bg-foreground/[0.09] font-medium text-foreground",
        !active && "text-foreground/85 hover:bg-foreground/[0.05]"
      )}
      onContextMenu={(event) => {
        event.preventDefault();
        setOpen(true);
      }}
    >
      <button
        type="button"
        onKeyDown={moveSidebarFocus}
        data-sidebar-row={source}
        data-session-id={sess.id}
        aria-current={active}
        title={`${sess.title} · ${runtime}`}
        onClick={select}
        className={cn(
          "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 text-left focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:outline-none",
          "group-hover:pr-8 group-focus-within:pr-8 [@media(hover:none)]:pr-8",
          shortcut && "pr-8"
        )}
      >
        <SessionLabel {...props} shortcut={shortcut} />
      </button>
      {shortcut && !open && (
        <kbd
          aria-hidden
          className="pointer-events-none absolute right-2 text-[10px] text-muted-foreground/70 group-focus-within:opacity-0 group-hover:opacity-0 [@media(hover:none)]:hidden"
        >
          ⌘{index + 1}
        </kbd>
      )}
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t("sidebar.actions")}
            title={t("sidebar.actions")}
            className="absolute right-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-foreground/[0.07] focus-visible:ring-2 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
          >
            <Ellipsis className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="right">
          <RowOptions sess={sess} select={select} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function renderActivity(
  activity: ReturnType<typeof useThreadActivity>,
  shortcut: boolean,
  updatedAt: string
) {
  if (activity?.label)
    return (
      <span
        className={cn(
          "shrink-0 text-[11px] font-normal group-hover:sr-only group-focus-within:sr-only group-has-[[data-state=open]]:sr-only [@media(hover:none)]:sr-only",
          activity.tone,
          shortcut && "sr-only"
        )}
      >
        {activity.label}
      </span>
    );
  if (!shortcut) return <ThreadTime updatedAt={updatedAt} />;
  return null;
}
