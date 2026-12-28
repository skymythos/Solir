import { useDraftCaret, useDraftSelection } from "../primitives/viewPosition";
import { useRef, useState, useCallback, type FormEvent, type KeyboardEvent } from "react";
import { DraftFormatting, draftSelection, markdownShortcut } from "./DraftFormatting";
import { formatMark, type DraftRange } from "../lib/draftFormatting";
import { MarkdownContent } from "./MarkdownContent";
import { Upload } from "lucide-react";
import { useSlice } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { Textarea } from "./ui/primitives";
import { ComposerContextStrip } from "./ComposerContextStrip";
import { AttachmentPills } from "./ComposerAttachmentControls";
import { IdeContext } from "./IdeContext";
import { ChatNotes } from "./ChatNotes";
import { ConversationGoal } from "./ConversationGoal";
import { ComposerQueueTray, useRestoreQueue } from "./ComposerQueueTray";
import { ComposerToolbar } from "./ComposerDockChrome";
import { ComposerReferences } from "./ComposerReferences";
import { ComposerMentionMenu } from "./ComposerMentionMenu";
import { VerifiedChangeBar } from "./VerifiedChangeBar";
import { RuntimeNotice } from "./RuntimeNotice";
import { ComposerQuoteBar } from "./ComposerQuoteBar";
import { ComposerSlashMenu, MountedCapabilityPills } from "./ComposerSlashMenu";
import { usePromptPrediction, PredictionHint } from "./PromptPrediction";
import { useComposerController } from "./useComposerController";

export function ComposerDock({
  side = false,
  project,
}: { readonly side?: boolean; readonly project?: boolean } = {}) {
  const key = useSlice((s) => s.sessionViewKey);
  let inputId = "solir-composer-input";
  if (side) inputId = "solir-sidechat-input";
  if (project) inputId = "solir-project-thread-input";
  return <SessionComposer key={key} side={side} inputId={inputId} />;
}

function ComposerSuggestions({ c }: { readonly c: ReturnType<typeof useComposerController> }) {
  return (
    <div
      data-composer-suggestions=""
      className="solir-thin-scroll absolute inset-x-0 bottom-full z-30 max-h-[min(45dvh,320px)] overflow-y-auto overscroll-contain empty:hidden"
    >
      {c.slashQuery !== null && (
        <ComposerSlashMenu
          query={c.slashQuery}
          items={c.slashItems}
          selectedIndex={c.selectedIndex}
          onSelect={c.selectSlashEntry}
          onDismiss={c.dismissPopover}
        />
      )}
      {c.slashQuery === null && c.picker.active && <ComposerMentionMenu picker={c.picker} />}
    </div>
  );
}
function SessionComposer({ side, inputId }: { readonly side: boolean; readonly inputId: string }) {
  const { t } = useI18n();
  const c = useComposerController();
  const [formatting, setFormatting] = useState(false);
  const restoreQueue = useRestoreQueue();

  return (
    <div
      ref={c.connectionRef}
      className="solir-thread-column pointer-events-none relative z-20 shrink-0 pb-1.5"
    >
      <div ref={restoreQueue} className="pointer-events-auto relative w-full">
        <ComposerSuggestions c={c} />
        {!side && <VerifiedChangeBar />}
        <ChatNotes />
        <ConversationGoal />
        <ComposerQueueTray />
        {c.offline && (
          <p role="alert" className="mb-2 px-3 text-xs text-muted-foreground">
            {t("thread.serviceClosed")}
          </p>
        )}
        {!c.offline && <RuntimeNotice connection={c.connection} />}
        <div
          data-testid="solir-composer-card"
          data-dragging={c.isDragging}
          onDragOver={c.onDragOver}
          onDragLeave={c.onDragLeave}
          onDrop={c.onDrop}
          className={cn(
            "solir-composer-glass relative rounded-[22px] transition-shadow",
            c.isDragging && "ring-2 ring-primary/45"
          )}
        >
          {c.isDragging && <DropFilesHint />}
          <form
            onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault();
              c.submitPrompt();
            }}
            className="space-y-2 px-2.5 pt-3 pb-2.5"
          >
            {c.batchScript && (
              <div data-testid="batch-script" className="px-1 text-xs text-muted-foreground">
                {t(c.batchScript.notice)}{" "}
                <code dir="ltr" className="whitespace-pre-wrap break-all">
                  {c.batchScript.command}
                </code>
              </div>
            )}
            <ComposerQuoteBar />
            <MountedCapabilityPills />
            <AttachmentPills />
            <CommandNotice unavailable={c.unavailable} />
            <ComposerReferences />
            <IdeContext model={c.ide} />
            <label htmlFor={inputId} className="sr-only">
              {side && t("sidechat.inputLabel")}
              {!side && t("composer.placeholder")}
            </label>
            <DraftEditor
              controller={c}
              inputId={inputId}
              side={side}
              formatting={formatting}
              toggle={() => setFormatting((open) => !open)}
            />
            <ComposerToolbar
              formatting={formatting}
              onFormat={() => setFormatting((open) => !open)}
              onSteer={() => c.submitPrompt(true)}
              canSend={c.canSend}
              isStreaming={c.isStreaming}
            />
          </form>
        </div>
        <ComposerContextStrip />
      </div>
    </div>
  );
}

function DropFilesHint() {
  const { t } = useI18n();
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[22px] bg-card/85 text-xs font-medium text-primary backdrop-blur-xs">
      <Upload className="size-4" aria-hidden="true" />
      <span>{t("composer.dropFilesHint")}</span>
    </div>
  );
}

function useDraftField(side: boolean) {
  const restore = useDraftSelection(side);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const bind = useCallback(
    (el: HTMLTextAreaElement | null) => {
      field.current = el;
      return restore(el);
    },
    [restore]
  );
  return { field, bind };
}

function DraftEditor({
  controller: c,
  inputId,
  formatting,
  toggle,
  side,
}: {
  controller: ReturnType<typeof useComposerController>;
  inputId: string;
  readonly formatting: boolean;
  readonly toggle: () => void;
  side: boolean;
}) {
  const { t } = useI18n();
  const { field, bind } = useDraftField(side);
  const { preview, setPreview, link, editLink } = useFormatting(formatting, c.draft);
  const close = () => {
    setPreview(false);
    editLink(undefined);
    toggle();
    field.current?.focus();
  };
  const pendingRef = useDraftCaret(field);
  const prediction = usePromptPrediction(
    [formatting, c.isDragging, c.connection, c.canSend].some(Boolean)
  );
  const commit = (change: DraftRange) => {
    if (link && link.text !== c.draft) return editLink(undefined);
    c.onDraftChange(change.text, change.start);
    setPreview(false);
    editLink(undefined);
    pendingRef.current = change;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (prediction.handleKey(e)) return;
    const mark = markdownShortcut(e);
    if (!mark) return c.onKeyDown(e);
    e.preventDefault();
    const range = draftSelection(e.currentTarget);
    if (!formatting) toggle();
    if (mark === "link") return editLink(range);
    commit(formatMark(range, mark));
  };
  const showing = preview && formatting && Boolean(c.draft);
  return (
    <>
      {formatting && (
        <DraftFormatting
          selection={() => (field.current && draftSelection(field.current)) || undefined}
          focus={() => field.current?.focus()}
          link={link}
          editLink={editLink}
          close={close}
          preview={showing}
          setPreview={setPreview}
          commit={commit}
        />
      )}
      {showing && (
        <div className="solir-thin-scroll max-h-[min(30dvh,200px)] overflow-auto px-2 text-sm">
          <MarkdownContent content={c.draft} />
        </div>
      )}
      <div ref={prediction.ref} className="grid min-w-0">
        <PredictionHint hint={prediction.hint} />
        <Textarea
          {...prediction.field}
          ref={bind}
          style={{ display: (showing && "none") || undefined }}
          id={inputId}
          spellCheck={false}
          rows={1}
          value={c.draft}
          onChange={(e) => c.onDraftChange(e.target.value, e.target.selectionStart)}
          onSelect={(e) =>
            c.setSelection({ draft: e.currentTarget.value, caret: e.currentTarget.selectionStart })
          }
          onKeyDown={onKeyDown}
          onPaste={c.onPaste}
          placeholder={prediction.placeholder(
            t((side && "sidechat.placeholder") || "composer.placeholder")
          )}
          className="solir-thin-scroll col-start-1 row-start-1 min-w-0 field-sizing-content max-h-[min(30dvh,200px)] min-h-9 overflow-y-auto overscroll-contain border-0 bg-transparent px-1.5 py-0.5 text-[15px] leading-[1.55] shadow-none focus-visible:ring-0"
        />
      </div>
    </>
  );
}

function useFormatting(formatting: boolean, draft: string) {
  const [preview, setPreview] = useState(false);
  const [link, editLink] = useState<DraftRange>();
  if (!formatting && link) editLink(undefined);
  if (preview && (!formatting || !draft)) setPreview(false);
  return { preview, setPreview, link, editLink };
}

function CommandNotice({ unavailable }: { readonly unavailable: boolean }) {
  const { t } = useI18n();
  if (!unavailable) return null;
  return (
    <output className="block px-1 text-xs text-muted-foreground">{t("agent.unavailable")}</output>
  );
}
