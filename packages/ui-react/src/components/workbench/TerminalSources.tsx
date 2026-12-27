import { useState } from "react";
import type { TerminalSource } from "@solir/protocol";
import { currentSources, terminalOwner } from "@solir/stave";
import {
  Check,
  Folder,
  FolderPlus,
  Folders,
  Loader2,
  Minus,
  Plus,
  Search,
  ArrowLeft,
  Terminal,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Popover, PopoverTrigger, PopoverContent } from "../ui/popover";
import { ToolButton } from "../ui/ToolChrome";
import type { TerminalModel } from "./useTerminalSurface";

const row =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-start hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60";
const input =
  "h-8 min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground";
const field =
  "flex items-center gap-2 rounded-md border border-border px-2 text-muted-foreground focus-within:border-ring";
type Panel = { m: TerminalModel; close: () => void };

export function Directory({ source }: { source: TerminalSource }) {
  return (
    <>
      <Folder className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{source.name}</span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {source.detail || source.cwd}
        </span>
      </span>
    </>
  );
}

export function AddSource({ back }: { back: () => void }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const sessionId = useSlice(terminalOwner);
  const sources = useSlice(currentSources);
  const [query, filter] = useState("");
  const [folder, change] = useState("");
  const busy = sources?.status === "loading";
  const available =
    sources?.available.filter((s) =>
      [s.name, s.cwd, s.detail].join(" ").toLowerCase().includes(query.trim().toLowerCase())
    ) ?? [];
  const add = async (sourceId: string, path?: string) => {
    if (busy) return;
    await dispatch({ kind: "pty.sources", action: "add", sourceId, folder: path });
  };
  return (
    <>
      <div className="flex items-center gap-1 text-xs font-medium">
        <ToolButton label={t("terminal.sources")} onClick={back}>
          <ArrowLeft />
        </ToolButton>
        {t("terminal.addCopy")}
      </div>
      <div className={field + " mx-1.5 my-2"}>
        <Search className="size-3.5" />
        <input
          aria-label={t("terminal.sourceFilter")}
          placeholder={t("terminal.sourceFilter")}
          value={query}
          onChange={(e) => filter(e.currentTarget.value)}
          className={input}
        />
      </div>
      <div className="max-h-48 overflow-y-auto">
        {available.map((s) => (
          <button
            type="button"
            className={row + " w-full"}
            title={s.cwd}
            key={s.sessionId}
            disabled={busy}
            onClick={() => void add(s.sessionId)}
          >
            <Directory source={s} />
            <Plus className="size-3.5 text-muted-foreground" />
          </button>
        ))}
        {!available.length && !busy && (
          <p className="p-2 text-muted-foreground">{t("terminal.emptySources")}</p>
        )}
      </div>
      <form
        className="mt-2 border-t border-border px-1.5 py-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (folder.trim()) void add(sessionId, folder.trim());
        }}
      >
        <label className="block">
          {t("terminal.sourceFolder")}
          <span className={field + " mt-2 pe-0.5"}>
            <input
              placeholder={t("terminal.sourceFolderHint")}
              value={folder}
              onChange={(e) => change(e.currentTarget.value)}
              className={input + " text-foreground"}
            />
            <ToolButton
              type="submit"
              label={t("terminal.sourceAdd")}
              disabled={!folder.trim() || busy}
            >
              <Plus />
            </ToolButton>
          </span>
        </label>
      </form>
    </>
  );
}

function RootList({ m, close, add }: Panel & { add: () => void }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const sources = useSlice(currentSources);
  const busy = sources?.status === "loading" || m.opening;
  const open = (s: TerminalSource) => {
    close();
    m.openSource(s);
  };
  return (
    <>
      <h3 className="px-2 py-1.5 font-medium">{t("terminal.sources")}</h3>
      <div className="max-h-64 overflow-y-auto">
        {sources?.roots.map((s) => (
          <div className="group flex items-center gap-1" key={s.cwd}>
            <button
              type="button"
              title={s.cwd}
              className={row}
              disabled={busy}
              onClick={() => open(s)}
            >
              <Directory source={s} />
              {s.cwd === m.session.cwd && <Check className="size-3.5 shrink-0" />}
            </button>
            <ToolButton
              label={t("terminal.sourceOpen", { name: s.name })}
              onClick={() => {
                close();
                m.newSource(s);
              }}
              disabled={busy}
            >
              <Terminal />
            </ToolButton>
            {s.key && (
              <ToolButton
                label={t("terminal.sourceRemove", { name: s.name })}
                disabled={busy}
                onClick={() =>
                  void dispatch({ kind: "pty.sources", action: "remove", sourceId: s.key })
                }
              >
                <Minus />
              </ToolButton>
            )}
            {!s.key && <span className="size-7" />}
          </div>
        ))}
      </div>
      <div className="mt-1 border-t border-border pt-1">
        <button type="button" className={row + " w-full"} disabled={busy} onClick={add}>
          <FolderPlus className="size-3.5" />
          {t("terminal.addCopy")}
        </button>
        <p className="px-2 py-1 text-[11px] leading-4 text-muted-foreground">
          {t("terminal.sourceHelp")}
        </p>
      </div>
    </>
  );
}

function SourcePicker({ m, close }: Panel) {
  const { t } = useI18n();
  const sources = useSlice(currentSources);
  const [adding, setAdding] = useState(false);
  const dispatch = useDispatch();
  const busy = sources?.status === "loading";
  return (
    <PopoverContent
      align="end"
      aria-label={t("terminal.sourceLabel")}
      className="max-h-[var(--radix-popover-content-available-height)] w-[min(340px,90vw)] overflow-y-auto p-1.5 text-xs"
      onCloseAutoFocus={(e) => {
        e.preventDefault();
        m.terminal.focus();
      }}
    >
      {adding && <AddSource back={() => setAdding(false)} />}
      {!adding && <RootList m={m} close={close} add={() => setAdding(true)} />}
      {busy && <Loader2 className="absolute end-3 top-3 size-3.5 animate-spin" />}
      {sources?.status === "failed" && (
        <div role="alert" className="p-2 text-xs text-destructive">
          {t("terminal.sourceFailed")}{" "}
          <button
            type="button"
            className="cursor-pointer underline"
            onClick={() => void dispatch({ kind: "pty.sources", action: "list" })}
          >
            {t("terminal.retry")}
          </button>
        </div>
      )}
    </PopoverContent>
  );
}

export function TerminalSources({ m }: { m: TerminalModel }) {
  const { t } = useI18n();
  const owner = useSlice(terminalOwner);
  const generation = useSlice((s) => currentSources(s)?.generation);
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  if (!owner) return null;
  function change(next: boolean) {
    setOpen(next);
    if (next) void dispatch({ kind: "pty.sources", action: "list" });
  }
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <ToolButton label={t("terminal.sourceLabel")} active={open} disabled={!m.connected}>
          <Folders />
        </ToolButton>
      </PopoverTrigger>
      <SourcePicker m={m} close={() => change(false)} key={String(generation)} />
    </Popover>
  );
}
