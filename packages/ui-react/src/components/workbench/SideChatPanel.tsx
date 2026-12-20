import { useCallback, type FormEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp } from "lucide-react";
import { useI18n } from "../../i18n";
import { useBlock, useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ScrollArea, Textarea } from "../ui/primitives";

function SideChatComposerForm({ sessionId }: { sessionId?: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const selectedCli = useSlice(
    (s) => s.sessions.find((item) => item.id === sessionId)?.cli ?? s.selectedCli
  );
  const draft = useSlice((s) => s.sideChatDraft);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const setDraft = (text: string) =>
    void dispatch({ kind: "composer.edit", text, viewKey, sideChat: true });

  const send = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    void dispatch({
      kind: "sidechat.send",
      prompt: trimmed,
      idempotencyKey: `side-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    });
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    send();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      send();
    }
  };

  return (
    <div className="px-3 pt-2 pb-3 sm:pb-4">
      <form
        onSubmit={handleSubmit}
        className="space-y-2 rounded-[18px] border border-border bg-card p-2.5 shadow-sm"
      >
        <label htmlFor="solir-sidechat-input" className="sr-only">
          {t("sidechat.inputLabel")}
        </label>
        <Textarea
          id="solir-sidechat-input"
          rows={2}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t("sidechat.placeholder")}
          className="max-h-32 min-h-[44px] px-1.5 py-0.5 text-[13px]"
        />
        <div className="flex items-center justify-between">
          <span className="px-1.5 font-mono text-xs text-muted-foreground">{selectedCli}</span>
          <Button
            type="submit"
            size="icon"
            aria-label={t("composer.send")}
            className="size-8 rounded-full"
          >
            <ArrowUp className="size-4" />
          </Button>
        </div>
      </form>
    </div>
  );
}

function SideChatMessage({ id }: { id: string }) {
  const block = useBlock(id);
  if (!block) return null;
  let style = "mr-4 bg-card";
  if (block.role === "user") style = "ml-6 bg-secondary";
  return (
    <div
      className={`rounded-xl border border-border px-3 py-2 text-xs text-foreground whitespace-pre-wrap ${style}`}
    >
      {block.content}
    </div>
  );
}

export function SideChatPanel({ sessionId }: { sessionId?: string }) {
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const dispatch = useDispatch();
  const target = useSlice(
    (s) => s.sessions.find((item) => item.id === sessionId && !item.archived)?.id
  );
  const ids = useSlice((s) => {
    if (target) return s.blockIdsBySession[target];
    return undefined;
  });
  const load = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || !target) return;
      void dispatch({ kind: "session.loadBlocks", sessionId: target });
    },
    [dispatch, target]
  );

  return (
    <div
      aria-label={tNat("native:toolbar.sideChatAria")}
      className="flex h-full w-full min-w-0 flex-col overflow-hidden"
    >
      <ScrollArea className="flex-1 p-3">
        <div ref={load} className="space-y-3">
          {!ids?.length && (
            <p className="rounded-xl border border-dashed border-border p-3 text-xs leading-relaxed text-muted-foreground">
              {t("sidechat.empty")}
            </p>
          )}
          {ids?.map((id) => (
            <SideChatMessage key={id} id={id} />
          ))}
        </div>
      </ScrollArea>
      <SideChatComposerForm sessionId={target} />
    </div>
  );
}
