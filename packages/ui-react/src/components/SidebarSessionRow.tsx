import { moveSidebarFocus } from "./sidebarGroups";
import {
  createContext,
  useContext,
  useCallback,
  useSyncExternalStore,
  useState,
  type ReactNode,
} from "react";
import { Archive, Ellipsis, GitBranch, LoaderCircle, Pin, PinOff, ShieldAlert } from "lucide-react";
import type { SessionSummary } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { formatThreadRuntimeBadge } from "./workspace/threadOverviewModel";

type Source = "pinned" | "recent" | "project" | "remote";
interface RowProps {
  readonly sess: SessionSummary;
  readonly source: Source;
  readonly index?: number;
  readonly pending?: boolean;
}

const Clock = createContext(0);

function readMinute() {
  return Math.floor(Date.now() / 60_000);
}

export function SidebarClock({ children }: { children: ReactNode }) {
  const { scheduler } = useStaveGraph();
  const subscribe = useCallback(
    (notify: () => void) => {
      function tick() {
        timer = scheduler.schedule(60_000, tick);
        notify();
      }
      let timer = scheduler.schedule(60_000 - (Date.now() % 60_000), tick);
      return () => timer.cancel();
    },
    [scheduler]
  );
  const minute = useSyncExternalStore(subscribe, readMinute, readMinute);
  return <Clock.Provider value={minute}>{children}</Clock.Provider>;
}

function elapsedLabel(minutes: number, t: ReturnType<typeof useI18n>["t"]) {
  if (minutes < 1) return t("sidebar.now");
  if (minutes < 60) return t("sidebar.minutes", { value: minutes });
  if (minutes < 1440) return t("sidebar.hours", { value: Math.floor(minutes / 60) });
  if (minutes < 10080) return t("sidebar.days", { value: Math.floor(minutes / 1440) });
  return t("sidebar.weeks", { value: Math.floor(minutes / 10080) });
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
      className="sr-only text-right text-[11px] font-normal tabular-nums text-muted-foreground group-has-[[data-state=open]]:invisible group-hover:invisible group-focus-within:invisible [@media(hover:none)]:invisible"
    >
      {elapsedLabel(minutes, t)}
    </time>
  );
}

function SessionStatus({ sess, pending, source }: RowProps) {
  const { t } = useI18n();
  const running = useSlice((s) => Boolean(s.streamingBySession[sess.id]));
  const unread = useSlice((s) => s.unreadBySession[sess.id] ?? 0);
  const waiting = useSlice((s) => Boolean(s.pendingUserInputBySession[sess.id]));
  if (pending || sess.pendingApproval || waiting)
    return (
      <ShieldAlert
        data-testid={`solir-${source}-approval-${sess.id}`}
        aria-label={t("ade.approvalNeededBadge")}
        className="size-3.5 shrink-0 text-[var(--warn)]"
      />
    );
  if (running)
    return (
      <LoaderCircle
        aria-label={t("ade.streamingBadge")}
        className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
      />
    );
  if (unread > 0)
    return (
      <span
        data-testid={`solir-${source}-unread-${sess.id}`}
        aria-label={t("ade.unreadBadge")}
        className="size-1.5 shrink-0 rounded-full bg-blue-500"
      />
    );
  if (sess.worktreeMode === "worktree")
    return <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />;
  return null;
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
  const nested = source === "project" || source === "remote";
  return (
    <>
      <span
        className={cn(
          "flex shrink-0 items-center justify-center",
          nested && "w-4",
          !nested && "empty:hidden"
        )}
      >
        <SessionStatus {...props} />
      </span>
      <span className="min-w-0 flex-1 truncate">{sess.title || t("sidebar.newChat")}</span>
      {!shortcut && <ThreadTime updatedAt={sess.updatedAt} />}
    </>
  );
}

export function SidebarSessionRow(props: RowProps) {
  const { sess, source, index } = props;
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const shortcut = index !== undefined && index < 9;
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
