import { useId, useState } from "react";
import type { StaveState } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import { Switch } from "./ui/primitives";
import { DialogFooter } from "./ui/dialog";
type View = NonNullable<StaveState["notes"]>;
type Data = NonNullable<View["data"]>;
function Choice({
  locked,
  inherited,
  label,
  description,
  checked,
  change,
}: {
  locked?: boolean;
  inherited?: boolean;
  label: string;
  description: string;
  checked: boolean;
  change: (x: boolean) => void;
}) {
  const id = useId();
  const { t } = useI18n();
  return (
    <label htmlFor={id} className="flex items-center gap-5 py-2">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
          {description}
        </span>
      </span>
      {inherited && <span className="text-xs text-muted-foreground">{t("chatNotes.default")}</span>}
      {!(inherited && locked) && (
        <Switch
          id={id}
          aria-label={label}
          disabled={locked}
          checked={checked}
          onCheckedChange={change}
        />
      )}
    </label>
  );
}

function MemorySummary({ notes, data }: { notes: View; data: Data }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  return (
    <>
      {data.use && data.started && (
        <Button
          size="sm"
          variant="outline"
          disabled={!!notes.pending || !data.summaryAvailable}
          title={(!data.summaryAvailable && t("chatNotes.offline")) || undefined}
          onClick={() => void dispatch({ kind: "session.notes", action: "summary" })}
        >
          {t("chatNotes.read")}
        </Button>
      )}
      {notes.summary !== undefined && (
        <p className="max-h-40 overflow-auto rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap">
          {notes.summary || t("chatNotes.empty")}
        </p>
      )}
    </>
  );
}
function pendingOrActive(notes: View, active: boolean) {
  return !!notes.error || active;
}
export function Memories({ notes, data }: { notes: View; data: Data }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [use, change] = useState(data.use);
  const [generate, setGenerate] = useState(data.generate);
  const active = useSlice((s) => s.isStreaming);
  let description = t("chatNotes.useHelp");
  if (data.started) description = t("chatNotes.locked");
  const [modified, mark] = useState(false);
  const inherited = data.inheritUse && (data.started || !modified);
  function done() {
    if (!modified) return void dispatch({ kind: "session.notes", action: "cancel" });
    void dispatch({ kind: "session.notes", action: "save", use, generate });
  }
  return (
    <>
      <div className="divide-y divide-border">
        <Choice
          label={t("chatNotes.use")}
          description={description}
          checked={use}
          inherited={inherited}
          change={(v) => {
            mark(true);
            change(v);
          }}
          locked={data.started || !!notes.pending}
        />
        <Choice
          label={t("chatNotes.generate")}
          description={t("chatNotes.generateHelp")}
          checked={generate}
          inherited={!data.configured && !modified}
          change={(v) => {
            mark(true);
            setGenerate(v);
          }}
          locked={!!notes.pending}
        />
      </div>
      <MemorySummary notes={notes} data={data} />
      {active && <p className="text-xs text-muted-foreground">{t("chatNotes.busy")}</p>}
      <DialogFooter>
        <Button
          variant="ghost"
          disabled={notes.pending === "save"}
          onClick={() => void dispatch({ kind: "session.notes", action: "cancel" })}
        >
          {t("history.cancel")}
        </Button>
        <Button disabled={!!notes.pending || pendingOrActive(notes, active)} onClick={done}>
          {t("chatNotes.done")}
        </Button>
      </DialogFooter>
    </>
  );
}
