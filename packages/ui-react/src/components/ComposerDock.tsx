import { useDraftSelection } from "../primitives/viewPosition";
import type { FormEvent } from "react";
import { Upload } from "lucide-react";
import { useSlice } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { Textarea } from "./ui/primitives";
import { ComposerContextStrip } from "./ComposerContextStrip";
import { AttachmentPills } from "./ComposerControls";
import { ConversationGoal } from "./ConversationGoal";
import { ComposerQueueTray, useRestoreQueue } from "./ComposerQueueTray";
import { ComposerToolbar } from "./ComposerDockChrome";
import { ComposerReferences } from "./ComposerReferences";
import { ComposerMentionMenu } from "./ComposerMentionMenu";
import { VerifiedChangeBar } from "./VerifiedChangeBar";
import { RuntimeNotice } from "./RuntimeNotice";
import { ComposerQuoteBar } from "./ComposerQuoteBar";
import { ComposerSlashMenu, MountedCapabilityPills } from "./ComposerSlashMenu";
import { useComposerController } from "./useComposerController";

export function ComposerDock({ side = false }: { readonly side?: boolean } = {}) {
  const key = useSlice((s) => s.sessionViewKey);
  return <SessionComposer key={key} side={side} />;
}

function ComposerSuggestions({ c }: { readonly c: ReturnType<typeof useComposerController> }) {
  return (
    <div className="solir-thin-scroll absolute inset-x-0 bottom-full z-30 max-h-[min(45dvh,320px)] overflow-y-auto overscroll-contain empty:hidden">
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
function SessionComposer({ side }: { readonly side: boolean }) {
  let inputId = "solir-composer-input";
  if (side) inputId = "solir-sidechat-input";
  const { t } = useI18n();
  const c = useComposerController();
  const restoreQueue = useRestoreQueue();

  return (
    <div
      ref={c.connectionRef}
      className="solir-thread-column pointer-events-none relative z-20 shrink-0 pb-1.5"
    >
      <div ref={restoreQueue} className="pointer-events-auto relative w-full">
        <ComposerSuggestions c={c} />
        {!side && <VerifiedChangeBar />}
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
            <ComposerReferences />
            <label htmlFor={inputId} className="sr-only">
              {side && t("sidechat.inputLabel")}
              {!side && t("composer.placeholder")}
            </label>
            <DraftEditor controller={c} inputId={inputId} side={side} />
            <ComposerToolbar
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

function DraftEditor({
  controller: c,
  inputId,
  side,
}: {
  controller: ReturnType<typeof useComposerController>;
  inputId: string;
  side: boolean;
}) {
  const { t } = useI18n();
  const editor = useDraftSelection(side);
  return (
    <Textarea
      ref={editor}
      id={inputId}
      spellCheck={false}
      rows={1}
      value={c.draft}
      onChange={(e) => c.onDraftChange(e.target.value, e.target.selectionStart)}
      onSelect={(e) =>
        c.setSelection({ draft: e.currentTarget.value, caret: e.currentTarget.selectionStart })
      }
      onKeyDown={c.onKeyDown}
      onPaste={c.onPaste}
      placeholder={(side && t("sidechat.placeholder")) || t("composer.placeholder")}
      className="solir-thin-scroll field-sizing-content max-h-[min(30dvh,200px)] min-h-9 overflow-y-auto overscroll-contain border-0 bg-transparent px-1.5 py-0.5 text-[15px] leading-[1.55] shadow-none focus-visible:ring-0"
    />
  );
}
