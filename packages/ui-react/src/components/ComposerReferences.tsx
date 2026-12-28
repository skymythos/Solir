import { useState } from "react";
import { Clipboard, ListChecks, MessageSquareText, X } from "lucide-react";
import { MAX_REFERENCE_LENGTH, referenceContent, type ComposerReference } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { mentionIcons } from "./ComposerMentionMenu";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import { Textarea } from "./ui/primitives";
import { categoryName } from "./composerMentionItems";

function useReferenceUpdate(item: ComposerReference, value: string, close: () => void) {
  const dispatch = useDispatch();
  const refs = useSlice((s) => s.composerReferences);
  const nonce = useSlice((s) => s.composerDraftNonce);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const draft = useSlice((s) => s.composerDraft);
  function update(mode: "save" | "insert" | "remove") {
    let references = refs.filter((x) => x.id !== item.id);
    if (mode === "save")
      references = refs.map((x) => {
        if (x.id === item.id) return { ...x, text: value };
        return x;
      });
    let text = draft;
    if (mode === "insert") text = [draft, value].filter(Boolean).join("\n\n");
    void dispatch({ kind: "composer.references", viewKey, nonce, references, text });
    close();
  }
  return update;
}

function useReferenceMount(item: ComposerReference) {
  return useSlice((s) => {
    if (item.kind !== "mcp") return;
    if (s.composerMode === "propose") return "text";
    if (s.composerMountedMcps.includes(item.label)) return;
    if (s.mcpServers.some((x) => x.enabled && "mcp:" + x.id === item.id && x.name === item.label))
      return "available";
  });
}

function ReferenceCard({ item }: { item: ComposerReference }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(() => referenceContent(item));
  const update = useReferenceUpdate(item, value, () => setOpen(false));
  const mount = useReferenceMount(item);
  const paste = item.kind === "paste";
  const label = item.label || t("mention.paste");
  const Icon = { ...mentionIcons, paste: Clipboard, review: MessageSquareText, checks: ListChecks }[
    item.kind
  ];
  return (
    <div
      className="flex min-w-0 max-w-full items-center rounded-lg border border-border/70 bg-secondary/40 px-1 text-xs"
      data-reference-kind={item.kind}
    >
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setValue(referenceContent(item));
        }}
      >
        <DialogTrigger asChild>
          <button
            type="button"
            aria-label={t("mention.previewDetails", { label })}
            className="flex min-w-0 items-center gap-1.5 px-1.5 py-1.5"
          >
            <Icon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 max-w-44 flex-col items-start text-left">
              <span className="w-full truncate">{label}</span>
              {item.subtitle && (
                <span className="w-full truncate text-[11px] text-muted-foreground">
                  {item.subtitle}
                </span>
              )}
            </span>
            {paste && (
              <span className="truncate text-[11px] text-muted-foreground">
                {t("mention.count", { count: item.text.length })}
              </span>
            )}
          </button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle className="truncate pr-8">{label}</DialogTitle>
          <DialogDescription>
            {t(categoryName[item.kind])} · {t("mention.count", { count: value.length })}
            {mount === "text" && <span className="block">{t("composer.proposalMcp")}</span>}
          </DialogDescription>
          <Textarea
            className="solir-thin-scroll max-h-[52dvh] min-h-44 resize-y overflow-auto font-mono text-sm"
            value={value}
            readOnly={!paste}
            aria-label={label}
            maxLength={MAX_REFERENCE_LENGTH}
            onChange={(e) => setValue(e.target.value)}
          />
          <DialogFooter>
            {mount === "available" && (
              <Button
                variant="outline"
                onClick={() => void dispatch({ kind: "composer.toggleMcp", name: item.label })}
              >
                {t("mention.mount")}
              </Button>
            )}
            <Button disabled={!value.trim()} variant="outline" onClick={() => update("insert")}>
              {t("mention.insert")}
            </Button>
            {paste && (
              <Button disabled={!value.trim()} onClick={() => update("save")}>
                {t("mention.save")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <button
        type="button"
        aria-label={t("mention.remove", { label })}
        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        onClick={() => update("remove")}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

export function ComposerReferences() {
  const refs = useSlice((s) => s.composerReferences);
  if (!refs.length) return null;
  return (
    <div className="solir-thin-scroll flex max-h-24 flex-wrap gap-1.5 overflow-y-auto px-1">
      {refs.map((x) => (
        <ReferenceCard key={x.id} item={x} />
      ))}
    </div>
  );
}
