import { lazy, Suspense, useMemo, useState } from "react";
import { useI18n } from "../../i18n";
import { ReviewMediaPreview } from "./ReviewMediaPreview";
import { DiffGapControl } from "./DiffGapControl";
import { hunkPatches, reviewLines } from "../../primitives/diffReview";
import {
  resolveDiffLineNumber,
  type ParsedDiffLine,
  type DiffViewMode,
} from "../../primitives/diffPatch";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  ContextMenuSeparator,
} from "../ui/context-menu";
import { HostTargets } from "./TreeActions";
import { useFileActions } from "./useFileActions";
import { FileHeading, HunkActions, canChangeHunks, type FileReviewProps } from "./DiffFileActions";
import { useInlineReview } from "./useInlineReview";
import { InlineDiffNoteComposer } from "./ReviewComment";
import { toggleEntry } from "../ui/ToolChrome";

const DiffRenderer = lazy(() => import("./review/DiffRenderer"));

const patchPageSize = 2000;

function LineMenu({
  m,
  file,
  line,
  selection,
  open,
}: FileReviewProps & { line: ParsedDiffLine; selection: string; open: () => void }) {
  const { t } = useI18n();
  const actions = useFileActions(file.path);
  const num = resolveDiffLineNumber(line) ?? 1;
  const source = file.path + ":" + num;
  return (
    <ContextMenuContent className="max-h-[80vh] min-w-48 overflow-auto [&_[role=menuitem]]:text-xs [&_svg]:size-3.5">
      {!m.historical && <ContextMenuItem onSelect={open}>{t("viewer.comment")}</ContextMenuItem>}
      <ContextMenuItem
        onSelect={() =>
          void m.dispatch({
            kind: "composer.setQuote",
            blockId: "diff:" + line.id,
            role: "user",
            sourceLabel: source,
            text: selection || line.text,
          })
        }
      >
        {t("review.addChat")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => m.open(file.path, num, line.kind === "del")}>
        {t("review.openFile")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      {!m.historical && actions.canOpen && <HostTargets open={actions.open} />}
      <ContextMenuItem
        disabled={!selection}
        onSelect={() => m.copy(selection, t("viewer.copySelection"))}
      >
        {t("viewer.copySelection")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => m.copy(source, t("review.copyLine"))}>
        {t("review.copyLine")}
      </ContextMenuItem>
      {!m.historical && actions.absolute !== file.path && (
        <ContextMenuItem onSelect={() => actions.copy(actions.absolute)}>
          {t("viewer.absolute")}
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={() => actions.copy(file.path)}>
        {t("viewer.relative")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => m.adjust({ wrap: !(m.options.wrap ?? true) })}>
        {t("viewer.wrapToggle")}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

function richPreview({ m, file }: FileReviewProps) {
  return !!(m.options.rich && !m.find.open && /\.mdx?$/i.test(file.path));
}

function useCardLines({ m, file }: FileReviewProps) {
  const [limit, setLimit] = useState(patchPageSize);
  const context = m.context?.get(file.path) ?? Boolean(m.isRepo && !m.options.fullContext);
  const raw = useMemo(
    () => reviewLines(file.path, file.patch, m.options.hideImports, context || undefined),
    [file, m.options.hideImports, context]
  );
  let stop = limit;
  if (m.active?.path === file.path)
    stop = Math.max(limit, raw.findIndex((line) => line.id === m.active?.id) + 20);
  const mutable =
    canChangeHunks(m) && raw.length <= stop && !raw.some((line) => line.gap?.state === "stale");
  const patches = useMemo(() => {
    if (mutable) return hunkPatches(file);
  }, [mutable, file]);
  const prepared = useMemo(() => raw.slice(0, stop), [raw, stop]);
  let mode: DiffViewMode = "unified";
  if (m.split) mode = "split";
  const rich = richPreview({ m, file });
  return { rich, patches, prepared, mode, raw, stop, setLimit };
}

function withinSelection(container: HTMLElement, node: Element) {
  const selection = container.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return "";
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer) || !range.intersectsNode(node)) return "";
  return selection.toString();
}

function ReviewBody({ m, file }: FileReviewProps) {
  const { t } = useI18n();
  const [selection, selectText] = useState("");
  const [selected, selectLine] = useState<ParsedDiffLine>();
  const { rich, patches, prepared, mode, raw, stop, setLimit } = useCardLines({ m, file });
  const inline = useInlineReview(file.path, prepared, m.comments);
  const editing = m.comments.target?.filePath === file.path;
  const detached = editing && (rich || !inline.draft);
  return (
    <Suspense
      fallback={
        <output className="block p-3 text-xs text-muted-foreground">{t("review.loading")}</output>
      }
    >
      {detached && <InlineDiffNoteComposer comments={m.comments} detached />}
      <ContextMenu>
        <ContextMenuTrigger
          asChild
          disabled={!m.projectId}
          onContextMenu={(event) => {
            if (!(event.target instanceof Element)) return event.preventDefault();
            const line = event.target.closest("[data-review-id]");
            if (!line) return event.preventDefault();
            selectText(withinSelection(event.currentTarget, line));
          }}
        >
          <div>
            <DiffRenderer
              onLineMenu={selectLine}
              filePath={file.path}
              patch={file.patch}
              prepared={prepared}
              renderGap={(line) => line.gap && <DiffGapControl m={m} file={file} gap={line.gap} />}
              viewMode={mode}
              emptyLabel={t("diff.noPatch")}
              wrap={m.options.wrap ?? true}
              words={m.options.wordDiff ?? true}
              hideImports={m.options.hideImports}
              rich={rich}
              selectedLines={inline.selectedLines}
              matches={m.matches}
              active={m.active}
              open={(line, before) => m.open(file.path, line, before)}
              renderHunk={(line) => {
                const patch = patches?.get(line.id);
                if (patch) return <HunkActions m={m} file={file} patch={patch} />;
              }}
              renderNoteTrigger={(line) => !m.historical && m.projectId && inline.trigger(line)}
              renderInlineComposer={inline.after}
            />
          </div>
        </ContextMenuTrigger>
        {selected && (
          <LineMenu
            m={m}
            file={file}
            selection={selection}
            line={selected}
            open={() => inline.open(selected.id)}
          />
        )}
      </ContextMenu>
      {raw.length > stop && (
        <button
          type="button"
          className="w-full cursor-pointer p-2 text-xs text-muted-foreground hover:bg-secondary"
          onClick={() => setLimit(stop + patchPageSize)}
        >
          {t("review.showMore")}
        </button>
      )}
    </Suspense>
  );
}

function cardState({ m, file }: FileReviewProps) {
  const { path } = file;
  const { collapsed, expanded } = m.options;
  let closed = !!collapsed?.includes(path);
  if (m.compact) closed = !expanded?.includes(path);
  if (m.active?.path === path) closed = false;
  function toggle() {
    if (m.compact) return m.adjust({ expanded: toggleEntry(expanded, path) });
    m.adjust({ collapsed: toggleEntry(collapsed, path) });
  }
  return { closed, toggle };
}
export function ReviewPatchCard({ m, file }: FileReviewProps) {
  const { path } = file;
  const { closed, toggle } = cardState({ m, file });
  const composing = m.comments.target?.filePath === path;
  const media = m.isRepo && /[.](png|jpe?g|gif|webp|bmp|ico|pdf)$/i.test(file.path);
  return (
    <section
      data-testid={"solir-diff-card-" + path}
      className="overflow-clip rounded-xl border border-border bg-background"
    >
      <FileHeading m={m} file={file} collapsed={closed} toggle={toggle} />
      {closed && composing && <InlineDiffNoteComposer comments={m.comments} detached />}
      {!closed && media && <ReviewMediaPreview file={file} m={m} />}
      {!closed && !media && <ReviewBody file={file} m={m} />}
    </section>
  );
}
