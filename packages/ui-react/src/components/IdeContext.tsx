import { useState } from "react";
import { CodeXml, FileText, X } from "lucide-react";
import { useI18n } from "../i18n";
import {
  canUseEditor,
  editorSnapshot,
  contextPrompt,
  type EditorSnapshot,
} from "../primitives/ideContext";
import { useActiveEditor, useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from "./ui/dialog";

type Review = { snapshot: EditorSnapshot; submit: (value: string) => void; stale?: boolean };
export function useIdeContext() {
  const graph = useStaveGraph();
  const source = useActiveEditor();
  const [review, show] = useState<Review>();
  const enabled = useSlice((s) => !!s.ideEnabled && canUseEditor(s));
  const dispatch = useDispatch();
  const snapshot = () => editorSnapshot(graph.getState(), source?.current ?? null);
  function prepare(submit: Review["submit"]) {
    const context = snapshot();
    if (!context) return submit("");
    show({ snapshot: context, submit });
  }
  function confirm(text: string) {
    if (!review || review.stale) return;
    if (JSON.stringify(snapshot()) !== JSON.stringify(review.snapshot))
      return show({ ...review, stale: true });
    show(undefined);
    review.submit(text);
  }
  return {
    enabled,
    prepare,
    confirm,
    review,
    cancel: () => show(undefined),
    disable: () => void dispatch({ kind: "composer.ide", enabled: false }),
  };
}
type Model = ReturnType<typeof useIdeContext>;

export function IdeContext({ model }: { model: Model }) {
  const { t } = useI18n();
  if (!model.enabled) return null;
  return (
    <>
      <button
        type="button"
        aria-label={t("ide.off")}
        title={t("ide.include")}
        onClick={model.disable}
        className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-full bg-secondary px-2 text-xs text-muted-foreground hover:text-foreground"
      >
        <CodeXml className="size-3.5" />
        {t("ide.title")}
        <X className="size-3" />
      </button>
      {model.review && <ContextReview review={model.review} model={model} />}
    </>
  );
}

export function IdeMenu({ close }: { close: () => void }) {
  const allowed = useSlice(canUseEditor);
  const selected = useSlice((s) => !!s.ideEnabled);
  const { t } = useI18n();
  const dispatch = useDispatch();
  if (!allowed) return null;
  return (
    <button
      type="button"
      aria-pressed={selected}
      title={t("ide.include")}
      onClick={() => {
        close();
        void dispatch({ kind: "composer.ide" });
      }}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-accent aria-pressed:bg-secondary"
    >
      <CodeXml className="size-4" />
      {t("ide.title")}
      <span className="ms-auto ps-6 text-xs text-muted-foreground">{t("ide.shortcut")}</span>
    </button>
  );
}

function lineRange(from: number, to: number) {
  if (from === to) return "L" + from;
  return "L" + from + "–" + to;
}

function ContextReview({ review, model }: { review: Review; model: Model }) {
  const { t } = useI18n();
  const { selected, files, extra, cli, model: target } = review.snapshot;
  const [include, set] = useState(!!selected?.text);
  const [paths, change] = useState(() => files.map((file) => file.path));
  function toggle(path: string) {
    if (paths.includes(path)) return change(paths.filter((x) => x !== path));
    change([...paths, path]);
  }
  const text = contextPrompt(review.snapshot, include, paths);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) model.cancel();
      }}
    >
      <DialogContent className="max-h-[88dvh] gap-3 overflow-y-auto sm:max-w-[530px]">
        <DialogHeader>
          <DialogTitle>{t("ide.review")}</DialogTitle>
          <DialogDescription>
            {t("ide.help", { target: [cli, target].filter(Boolean).join(" · ") })}
          </DialogDescription>
        </DialogHeader>
        {selected && (
          <section className="space-y-2">
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={include}
                disabled={selected.tooLarge}
                onChange={() => set(!include)}
              />
              <span className="truncate font-mono">
                {selected.path} · {lineRange(selected.from, selected.to)}
              </span>
            </label>
            {selected.tooLarge && <p className="text-sm text-muted-foreground">{t("ide.large")}</p>}
            {selected.text && (
              <pre
                dir="ltr"
                className="max-h-48 overflow-auto rounded-lg border border-border bg-muted p-3 font-mono text-xs"
              >
                {selected.text}
              </pre>
            )}
          </section>
        )}
        <section className="space-y-1">
          <h3 className="text-sm font-medium">{t("ide.files")}</h3>
          {!files.length && <p className="text-xs text-muted-foreground">{t("ide.empty")}</p>}
          <div className="max-h-48 overflow-auto">
            {files.map((file) => (
              <label
                key={file.tabId}
                className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-xs hover:bg-secondary/60"
              >
                <input
                  type="checkbox"
                  checked={paths.includes(file.path)}
                  onChange={() => toggle(file.path)}
                />
                <FileText className="size-3.5 shrink-0" />
                <span dir="ltr" className="truncate">
                  {file.path}
                </span>
                {file.dirty && (
                  <span className="ms-auto text-muted-foreground">{t("ide.dirty")}</span>
                )}
              </label>
            ))}
          </div>
          {extra > 0 && (
            <p className="text-xs text-muted-foreground">{t("ide.extra", { count: extra })}</p>
          )}
        </section>
        {review.stale && (
          <p role="alert" className="text-sm text-destructive">
            {t("ide.stale")}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={model.cancel}>
            {t("history.cancel")}
          </Button>
          <Button disabled={review.stale} onClick={() => model.confirm(text)}>
            {text && t("ide.send")}
            {!text && t("ide.skip")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
