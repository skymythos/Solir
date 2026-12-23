import { useState } from "react";
import {
  Check,
  MessagesSquare,
  LoaderCircle,
  MessageSquare,
  MessageSquarePlus,
} from "lucide-react";
import { useSideChatLabels } from "./sideChatLabels";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

export function SideChatStatus({ id }: { readonly id: string }) {
  const { t } = useI18n();
  const running = useSlice((s) => s.streamingBySession[id]);
  const pending = useSlice(
    (s) => s.sessions.find((x) => x.id === id)?.pendingApproval || s.pendingUserInputBySession[id]
  );
  const unread = useSlice((s) => s.unreadBySession[id]);
  if (pending)
    return (
      <output
        aria-label={t("sidechat.waiting")}
        className="size-2 shrink-0 rounded-full bg-[var(--warn)]"
      />
    );
  if (running)
    return (
      <LoaderCircle
        aria-label={t("sidechat.active")}
        className="size-3 shrink-0 motion-safe:animate-spin"
      />
    );
  if (unread)
    return (
      <output
        aria-label={t("sidechat.unread")}
        className="size-2 shrink-0 rounded-full bg-blue-500"
      />
    );
  return null;
}

function ChatLink({
  id,
  title,
  close,
}: {
  readonly id: string;
  readonly title: string;
  readonly close?: () => void;
}) {
  const dispatch = useDispatch();
  const active = useSlice(
    (s) =>
      s.workbenchOpen &&
      s.workspaceTabs.some(
        (tab) => tab.kind === "sidechat" && tab.id === s.activeWorkspaceTabId && tab.targetId === id
      )
  );
  return (
    <button
      type="button"
      title={title}
      aria-current={active}
      className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-secondary aria-[current=true]:bg-secondary/70"
      onClick={() => {
        void dispatch({ kind: "sidechat.open", targetId: id });
        close?.();
      }}
    >
      <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="flex-1 truncate">{title}</span>
      <SideChatStatus id={id} />
      {active && <Check className="size-3.5" />}
    </button>
  );
}

export function SideChatList({
  close,
  always = false,
}: {
  readonly close?: () => void;
  readonly always?: boolean;
}) {
  const { t } = useI18n();
  const chats = useSideChatLabels();
  const dispatch = useDispatch();
  if (!always && !chats.size) return null;
  return (
    <section className="border-t border-border/60 px-1.5 pt-1 pb-1.5 first:border-none">
      <div className="flex items-center justify-between py-1 pr-1 pl-2 text-xs font-medium text-muted-foreground">
        {t("sidechat.heading")}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("sidechat.start")}
          title={t("sidechat.start")}
          onClick={() => {
            void dispatch({ kind: "sidechat.open" });
            close?.();
          }}
        >
          <MessageSquarePlus />
        </Button>
      </div>
      <div className="solir-thin-scroll max-h-52 overflow-y-auto">
        {Array.from(chats, ([id, title]) => (
          <ChatLink key={id} id={id} title={title} close={close} />
        ))}
      </div>
    </section>
  );
}

export function SideChatMenu() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          title={t("sidechat.heading")}
          aria-label={t("sidechat.heading")}
        >
          <MessagesSquare />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-0">
        <SideChatList always close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
