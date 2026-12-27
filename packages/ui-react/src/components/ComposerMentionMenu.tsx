import { useCallback } from "react";
import {
  ArrowLeft,
  AtSign,
  Bot,
  Boxes,
  Check,
  ChevronRight,
  FileCode2,
  Folder,
  Globe,
  MessagesSquare,
  Network,
  Radio,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { chatExcerpt, mentionSessions } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "./ui/dialog";
import type { MentionPicker } from "./useMentionPicker";
import { categoryName, type MentionItem } from "./composerMentionItems";

const noBlocks: readonly string[] = [];
export const mentionIcons = {
  file: FileCode2,
  folder: Folder,
  chat: MessagesSquare,
  agent: Bot,
  live: Radio,
  browser: Globe,
  mcp: Network,
  app: Boxes,
  skill: Sparkles,
  category: AtSign,
};

function ChatPreview({ item, picker }: { item: MentionItem; picker: MentionPicker }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const id = item.sessionId ?? "";
  const loading = useSlice((s) => s.loadingSessionIds[id]);
  const text = useSlice((s) => {
    const chat = mentionSessions(s).find((x) => x.id === id);
    if (!chat) return "";
    return chatExcerpt(chat, s.blockIdsBySession[id] ?? noBlocks, s.blocksById);
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) picker.preview.close();
      }}
    >
      <DialogContent>
        <DialogTitle className="truncate pr-8">{item.label}</DialogTitle>
        <DialogDescription>{t("mention.preview")}</DialogDescription>
        {loading && <p className="text-xs text-muted-foreground">{t("mention.wait")}</p>}
        {!loading && !text && (
          <div className="text-sm text-muted-foreground">
            {t("mention.unavailable")}
            <Button
              variant="link"
              onClick={() =>
                void dispatch({ kind: "session.loadBlocks", sessionId: id, force: true })
              }
            >
              {t("mention.retry")}
            </Button>
          </div>
        )}
        {text && (
          <pre className="max-h-[45dvh] overflow-auto rounded-lg bg-muted/50 p-3 font-sans text-sm whitespace-pre-wrap wrap-anywhere">
            {text}
          </pre>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={picker.preview.close}>
            {t("mention.cancel")}
          </Button>
          <Button
            disabled={!text || Boolean(loading)}
            onClick={() => picker.attach({ id: item.id, label: item.label, kind: "chat", text })}
          >
            {t("mention.use")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MentionRow({
  item,
  picker,
  index,
}: {
  item: MentionItem;
  picker: MentionPicker;
  index: number;
}) {
  const Icon = mentionIcons[item.category ?? item.type];
  const checked = useSlice(
    (s) =>
      s.composerReferences.some((x) => x.id === item.id) ||
      (item.type === "skill" && s.composerMountedSkills.includes(item.label))
  );
  const { t } = useI18n();
  const selected = index === picker.index;
  const reveal = useCallback(
    (el: HTMLButtonElement | null) => {
      if (selected) el?.scrollIntoView?.({ block: "nearest" });
    },
    [selected]
  );
  let detail = item.detail;
  if (detail === item.label) detail = "";
  if (item.type !== "skill" && item.type !== "category" && !picker.category)
    detail = [t(categoryName[item.type]), detail].filter(Boolean).join(" · ");
  return (
    <button
      ref={reveal}
      type="button"
      aria-current={selected}
      data-mention-type={item.category ?? item.type}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => picker.select(item)}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-secondary",
        selected && "bg-accent text-accent-foreground"
      )}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="max-w-[75%] truncate">{item.label}</span>
      <span className="flex-1 truncate text-xs text-muted-foreground" title={detail}>
        {detail}
      </span>
      {checked && <Check className="size-3.5 text-[var(--ok)]" />}
      {item.category && <ChevronRight className="size-3.5 text-muted-foreground" />}
    </button>
  );
}

function listsFiles(picker: MentionPicker) {
  if (picker.active?.trigger !== "@") return false;
  return !picker.category || picker.category === "file" || picker.category === "folder";
}

function useFileQuery(picker: MentionPicker) {
  const dispatch = useDispatch();
  const { scheduler } = useStaveGraph();
  const catalog = useSlice((s) => s.fileCatalog);
  const project = useSlice((s) => s.activeProjectId);
  const query = picker.active?.query.toLowerCase();
  const files = listsFiles(picker);
  const load = files && project && !catalog;
  const search =
    files && catalog?.truncated && catalog.status === "ready" && catalog.mention?.filter !== query;
  return useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      if (load) void dispatch({ kind: "files.browse" });
      if (!search || !query) return;
      const timer = scheduler.schedule(
        "mentionSearch",
        () => void dispatch({ kind: "files.browse", target: "mention", filter: query })
      );
      return () => timer.cancel();
    },
    [load, search, dispatch, query, scheduler]
  );
}

export function ComposerMentionMenu({ picker }: { picker: MentionPicker }) {
  const { t } = useI18n();
  const ref = useFileQuery(picker);
  const mention = picker.active;
  if (!mention) return null;
  let title = t("mention.title");
  if (mention.trigger === "$") title = t("composer.mentionSkillTitle");
  if (picker.category) title = t(categoryName[picker.category]);
  return (
    <div
      ref={ref}
      data-testid="solir-composer-mention-menu"
      data-mention-trigger={mention.trigger}
      className="mb-2 w-full max-w-md overflow-hidden rounded-2xl border border-border/80 bg-popover p-1 shadow-lg"
    >
      <MentionHeader picker={picker} title={title} />
      {picker.full && mention.trigger === "@" && <p className="p-2 text-xs">{t("mention.max")}</p>}
      {!picker.items.length && (
        <p className="p-3 text-xs text-muted-foreground">{t("mention.empty")}</p>
      )}
      <fieldset
        aria-label={title}
        className="solir-thin-scroll max-h-[min(35dvh,270px)] overflow-auto overscroll-contain"
      >
        {picker.items.map((item, index) => (
          <MentionRow key={item.id} item={item} picker={picker} index={index} />
        ))}
      </fieldset>
      {picker.preview.chat && <ChatPreview item={picker.preview.chat} picker={picker} />}
    </div>
  );
}
function MentionHeader({ picker, title }: { picker: MentionPicker; title: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-muted-foreground">
      {picker.category && (
        <button
          type="button"
          aria-label={t("mention.return")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={picker.back}
        >
          <ArrowLeft className="size-3.5" />
        </button>
      )}
      <span className="flex-1 font-medium">{title}</span>
      {(picker.category === "file" || picker.category === "folder") && (
        <button
          type="button"
          aria-label={t("mention.refresh")}
          onClick={() => void dispatch({ kind: "files.browse" })}
        >
          <RefreshCw className="size-3.5" />
        </button>
      )}
      <span className="truncate text-[11px]">{t("composer.slashHint")}</span>
      <button
        type="button"
        aria-label={t("mention.hide")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={picker.dismiss}
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
