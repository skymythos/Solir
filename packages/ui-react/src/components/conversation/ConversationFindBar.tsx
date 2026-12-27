import { useRef, useCallback, type KeyboardEvent } from "react";
import {
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  LoaderCircle,
  Regex,
  RotateCcw,
  WholeWord,
  X,
} from "lucide-react";
import type { ConversationFind } from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import {
  useFindCommands,
  useFindLocation,
  type ConversationViewport,
} from "../../primitives/useConversationFind";
import { Button } from "../ui/button";

const maximumQueryChars = 1024;

const toggles = [
  ["caseSensitive", "chatFind.case", CaseSensitive],
  ["wholeWord", "chatFind.word", WholeWord],
  ["regex", "chatFind.regex", Regex],
] as const;
function resultLabel(t: TranslateFn, find: ConversationFind) {
  if (!find.query) return "";
  if (find.status === "invalid") return t("chatFind.invalid");
  if (find.status === "stale") return t("chatFind.stale");
  if (find.status === "failed") return t("chatFind.failed");
  if (find.status !== "ready") return t("chatFind.searching");
  if (!find.hits.length) return t("chatFind.none");
  let count = String(find.hits.length);
  if (find.truncated) count += "+";
  return [String(find.index + 1), count].join(" / ");
}
function FindInput({
  find,
  sid,
  onEscape,
}: {
  readonly find: ConversationFind;
  readonly sid: string;
  onEscape: () => void;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const input = useRef<HTMLInputElement>(null);
  const connect = useCallback(
    (el: HTMLInputElement | null) => {
      input.current = el;
      if (!find.focus || !el) return;
      el.focus({ preventScroll: true });
      el.select();
    },
    [find.focus]
  );
  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5 rounded-lg bg-secondary/75 pl-2 pr-0.5 focus-within:ring-1 focus-within:ring-border">
      <input
        ref={connect}
        value={find.query}
        className="h-7 min-w-10 flex-1 bg-transparent text-[13px] outline-none"
        maxLength={maximumQueryChars}
        aria-label={t("chatFind.title")}
        placeholder={t("chatFind.placeholder")}
        onChange={(e) =>
          void dispatch({
            kind: "conversation.find",
            action: "query",
            query: e.target.value,
            sessionId: sid,
          })
        }
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            return onEscape();
          }
          if (e.key !== "Enter") return;
          e.preventDefault();
          let step: 1 | -1 = 1;
          if (e.shiftKey) step = -1;
          void dispatch({ kind: "conversation.find", action: "move", step, sessionId: sid });
        }}
      />
      {toggles.map(([name, label, Icon]) => (
        <Button
          key={name}
          type="button"
          variant="ghost"
          size="icon-sm"
          title={t(label)}
          aria-label={t(label)}
          aria-pressed={find[name]}
          className="size-6 shrink-0 text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm"
          onClick={() => {
            void dispatch({
              kind: "conversation.find",
              action: "query",
              sessionId: sid,
              [name]: !find[name],
            });
            input.current?.focus();
          }}
        >
          <Icon className="size-3.5" />
        </Button>
      ))}
    </div>
  );
}

function visible(find: ConversationFind, failed: boolean) {
  return !find.jumpOnly || failed || find.status !== "ready";
}
function shouldRetry(find: ConversationFind, failed: boolean) {
  return failed || find.status === "failed" || find.status === "stale";
}

export function ConversationFindBar({ viewport }: { readonly viewport: ConversationViewport }) {
  const dispatch = useDispatch();
  const sid = useSlice((s) => s.activeSessionId);
  const find = useSlice((s) => s.findBySession[s.activeSessionId]);
  const { t } = useI18n();
  const { locating, failed } = useFindLocation(viewport, find);
  useFindCommands(sid, find);
  if (!find || !visible(find, failed)) return null;
  const close = () => {
    void dispatch({ kind: "conversation.find", action: "close", sessionId: sid });
    viewport.current?.focus({ preventScroll: true });
  };
  const canMove = find.status === "ready" && find.hits.length > 0;
  const retry = shouldRetry(find, failed);
  let label = resultLabel(t, find);
  if (locating) label = t("chatFind.loading");
  if (failed) label = t("chatFind.failed");
  return (
    <search
      aria-label={t("chatFind.title")}
      className="z-20 mx-2 mt-1 flex w-[min(calc(100%-1rem),26rem)] shrink-0 flex-wrap items-center gap-1 self-end rounded-xl border border-border bg-popover p-1 shadow-sm"
    >
      <FindInput find={find} sid={sid} onEscape={close} />
      <span aria-live="polite" className="px-1 text-[11px] tabular-nums text-muted-foreground">
        {label}
      </span>
      {find.status === "loading" && (
        <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
      )}
      {retry && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("chatFind.refresh")}
          title={t("chatFind.refresh")}
          onClick={() => {
            if (failed)
              return void dispatch({
                kind: "session.loadBlocks",
                sessionId: sid,
                older: true,
                force: true,
              });
            void dispatch({ kind: "conversation.find", action: "query", sessionId: sid });
          }}
        >
          <RotateCcw />
        </Button>
      )}
      <FindNav sid={sid} canMove={canMove} close={close} />
    </search>
  );
}

function FindNav({ sid, canMove, close }: { sid: string; canMove: boolean; close: () => void }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  return (
    <div className="ml-auto flex items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={!canMove}
        title={t("chatFind.previous")}
        aria-label={t("chatFind.previous")}
        onClick={() =>
          void dispatch({ kind: "conversation.find", action: "move", step: -1, sessionId: sid })
        }
      >
        <ChevronUp />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={!canMove}
        title={t("chatFind.next")}
        aria-label={t("chatFind.next")}
        onClick={() =>
          void dispatch({ kind: "conversation.find", action: "move", step: 1, sessionId: sid })
        }
      >
        <ChevronDown />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        title={t("chatFind.close")}
        aria-label={t("chatFind.close")}
        onClick={close}
      >
        <X />
      </Button>
    </div>
  );
}
