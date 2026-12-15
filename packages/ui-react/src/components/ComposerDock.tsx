import type { FormEvent } from "react";
import { Upload } from "lucide-react";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { Textarea } from "./ui/primitives";
import { ComposerContextStrip } from "./ComposerContextStrip";
import { AttachmentPills } from "./ComposerControls";
import { ComposerToolbar } from "./ComposerDockChrome";
import { ComposerMentionMenu } from "./ComposerMentionMenu";
import { ComposerQueueTray } from "./ComposerQueueTray";
import { ComposerQuoteBar } from "./ComposerQuoteBar";
import { ComposerSlashMenu, MountedCapabilityPills } from "./ComposerSlashMenu";
import { useComposerController } from "./useComposerController";

export function ComposerDock() {
  const { t } = useI18n();
  const c = useComposerController();
  const hasDraft = c.draft.trim().length > 0;
  const canSend = (hasDraft || c.attachmentsCount > 0) && !c.isStreaming;

  return (
    <div className="pointer-events-none sticky bottom-0 z-20 px-4 pt-2 pb-3 sm:px-6 sm:pb-4">
      <div className="pointer-events-auto mx-auto w-full max-w-[680px]">
        {c.slashQuery !== null && (
          <ComposerSlashMenu
            query={c.slashQuery}
            items={c.slashItems}
            selectedIndex={c.selectedIndex}
            onSelect={c.selectSlashEntry}
            onDismiss={c.dismissPopover}
          />
        )}
        {c.slashQuery === null && c.activeMention !== null && (
          <ComposerMentionMenu
            mention={c.activeMention}
            items={c.mentionItems}
            selectedIndex={c.selectedIndex}
            onSelect={c.selectMentionEntry}
            onDismiss={c.dismissPopover}
          />
        )}
        <ComposerQueueTray />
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
          {c.isDragging && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[22px] bg-card/85 text-xs font-medium text-primary backdrop-blur-xs">
              <Upload className="size-4" aria-hidden="true" />
              <span>{t("composer.dropFilesHint")}</span>
            </div>
          )}
          <div className="border-b border-foreground/[0.06] px-2 pt-1 pb-0.5">
            <ComposerContextStrip />
          </div>
          <form
            onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault();
              c.submitPrompt(false);
            }}
            className="space-y-1.5 px-3 pt-2 pb-2.5"
          >
            <ComposerQuoteBar />
            <MountedCapabilityPills />
            <AttachmentPills />
            <label htmlFor="solir-composer-input" className="sr-only">
              {t("composer.placeholder")}
            </label>
            <Textarea
              ref={c.bindTextarea}
              id="solir-composer-input"
              rows={2}
              value={c.draft}
              onChange={(e) => c.onDraftChange(e.target.value)}
              onKeyDown={c.onKeyDown}
              onPaste={c.onPaste}
              placeholder={t("composer.placeholder")}
              className="max-h-[200px] min-h-[44px] border-0 bg-transparent px-0.5 py-0.5 text-[14px] shadow-none focus-visible:ring-0"
            />
            <ComposerToolbar
              canSend={canSend}
              canSteer={hasDraft}
              isStreaming={c.isStreaming}
              followUpQueueMode={c.followUpQueueMode}
            />
          </form>
        </div>
      </div>
    </div>
  );
}
