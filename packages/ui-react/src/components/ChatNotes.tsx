import { Memories } from "./MemoryChoices";
import { useCallback, useState } from "react";
import { LoaderCircle } from "lucide-react";
import type { StaveState } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import { Textarea } from "./ui/primitives";
import { Button } from "./ui/button";

const maximumNoteChars = 1000;

type View = NonNullable<StaveState["notes"]>;
type Data = NonNullable<View["data"]>;

function Notice({ notes }: { notes: View }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  if (notes.error)
    return (
      <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
        {t("chatNotes.error")}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void dispatch({ kind: "session.notes", action: "reload" })}
        >
          {t("chatNotes.reload")}
        </Button>
      </div>
    );
  if (notes.pending === "read")
    return (
      <LoaderCircle aria-label={t("chatNotes.reading")} className="mx-auto size-5 animate-spin" />
    );
  return null;
}

function Feedback({ notes, id, data }: { notes: View; id: string; data: Data }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const current = data.feedback.get(id);
  const [detail, edit] = useState(current?.detail ?? "");
  const disabled = !!notes.pending || notes.error;
  return (
    <>
      <Textarea
        aria-label={t("chatNotes.why")}
        placeholder={t("chatNotes.why")}
        className="min-h-24"
        maxLength={maximumNoteChars}
        disabled={disabled}
        value={detail}
        onChange={(event) => edit(event.target.value)}
      />
      <DialogFooter>
        {current && (
          <Button
            variant="ghost"
            disabled={disabled}
            className="me-auto text-destructive"
            onClick={() => void dispatch({ kind: "session.notes", action: "remove" })}
          >
            {t("chatNotes.clear")}
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={notes.pending === "save"}
          onClick={() => void dispatch({ kind: "session.notes", action: "cancel" })}
        >
          {t("history.cancel")}
        </Button>
        <Button
          disabled={disabled}
          onClick={() => void dispatch({ kind: "session.notes", action: "save", detail })}
        >
          {t("chatNotes.submit")}
        </Button>
      </DialogFooter>
    </>
  );
}

function panelData(notes: View) {
  if (notes.pending !== "read") return notes.data;
}
function NotesPanel({ notes }: { notes: View }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const { panel } = notes;
  const data = panelData(notes);
  if (!panel) return null;
  let title = t("chatNotes.title");
  let description = t("chatNotes.scope");
  if (data && data.configured) description = t("chatNotes.configured");
  if (panel.kind === "feedback") {
    title = t("chatNotes.good");
    if (panel.rating === "down") title = t("chatNotes.bad");
    description = t("chatNotes.local");
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void dispatch({ kind: "session.notes", action: "cancel" });
      }}
    >
      <DialogContent className="sm:max-w-[430px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Notice notes={notes} />
        {data && panel.kind === "memory" && (
          <Memories key={data.version} data={data} notes={notes} />
        )}
        {data && panel.kind === "feedback" && (
          <Feedback
            key={data.version + panel.blockId}
            id={panel.blockId}
            data={data}
            notes={notes}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ChatNotes() {
  const dispatch = useDispatch();
  const notes = useSlice((s) => s.notes);
  const sid = useSlice((s) => s.activeSessionId);
  const attach = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node && sid) void dispatch({ kind: "session.notes", action: "inspect" });
    },
    [dispatch, sid]
  );
  return (
    <>
      <span hidden ref={attach} />
      {notes?.panel && <NotesPanel notes={notes} />}
    </>
  );
}
