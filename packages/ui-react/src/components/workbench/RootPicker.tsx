import { useState } from "react";
import { currentSources, terminalOwner, type IntentDispatcher } from "@solir/stave";
import { Check, Folders, FolderPlus, Layers3, Loader2, Minus } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice, useDispatch } from "../../primitives/StaveContext";
import { ToolButton } from "../ui/ToolChrome";
import { Popover, PopoverTrigger, PopoverContent } from "../ui/popover";
import { AddSource, Directory } from "./TerminalSources";

const multipleRoots = 2;

export function openLinked(
  dispatch: IntentDispatcher["dispatch"],
  root: string,
  name: string,
  { path = "", line }: { path?: string; line?: number } = {}
) {
  const targetId = JSON.stringify([root, path, line]);
  const title = path.split("/").at(-1) || name;
  void dispatch({
    kind: "workspaceTab.upsert",
    activate: true,
    tab: { id: "linked:" + targetId, kind: "source-tree", order: 0, targetId, title },
  });
}
const item =
  "flex items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs hover:bg-accent cursor-pointer disabled:opacity-60";
type Props = { root?: string; compare?: (key: string) => void };
function AllRoots({ root, compare, close }: Props & { close: () => void }) {
  const { t } = useI18n();
  const count = useSlice((s) => currentSources(s)?.roots.length ?? 0);
  if (!compare || count < multipleRoots) return null;
  return (
    <button
      type="button"
      className={item + " w-full"}
      onClick={() => {
        close();
        compare("all");
      }}
    >
      <Layers3 size={15} />
      {t("repo.all")}
      {root === "all" && <Check className="ms-auto size-3.5" />}
    </button>
  );
}
function Choices({ root = "", compare, close }: { close: () => void } & Props) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const sources = useSlice(currentSources);
  const [add, show] = useState(false);
  const busy = sources?.status === "loading";
  function choose(key: string, name: string) {
    close();
    if (compare) return compare(key);
    if (!key) {
      void dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
      return;
    }
    openLinked(dispatch, key, name);
  }
  if (add) return <AddSource back={() => show(false)} />;
  return (
    <>
      <div className="px-2 py-1.5 text-xs font-medium">{t("repo.change")}</div>
      <AllRoots root={root} compare={compare} close={close} />
      <div className="max-h-64 overflow-y-auto">
        {sources?.roots.map((source, index) => {
          let key = source.key;
          if (!index) key = "";
          return (
            <div key={source.key} className="flex items-center gap-1">
              <button
                type="button"
                className={item + " min-w-0 flex-1"}
                disabled={busy}
                aria-label={t("repo.open", { name: source.name })}
                onClick={() => choose(key, source.name)}
              >
                <Directory source={source} />
                {key === root && <Check className="size-3.5" />}
              </button>
              {key && (
                <ToolButton
                  disabled={busy}
                  label={t("terminal.sourceRemove", { name: source.name })}
                  onClick={() =>
                    void dispatch({ kind: "pty.sources", action: "remove", sourceId: key })
                  }
                >
                  <Minus />
                </ToolButton>
              )}
            </div>
          );
        })}
      </div>
      {busy && <Loader2 className="m-2 size-4 animate-spin" />}
      {sources?.status === "failed" && (
        <p role="alert" className="p-2 text-xs text-destructive">
          {t("terminal.sourceFailed")}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void dispatch({ kind: "pty.sources", action: "list" })}
          >
            {t("repo.retry")}
          </button>
        </p>
      )}
      <div className="my-1 border-t border-border" />
      <button className={item + " w-full"} type="button" disabled={busy} onClick={() => show(true)}>
        <FolderPlus size={15} />
        {t("terminal.addCopy")}
      </button>
      <p className="p-2 text-[11px] text-muted-foreground">{t("repo.linked")}</p>
    </>
  );
}

export function RootPicker(props: Props) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const owner = useSlice(terminalOwner);
  const connected = useSlice((s) => s.connected && s.ptyAvailable);
  const sources = useSlice(currentSources);
  if (!owner) return null;
  function change(next: boolean) {
    setOpen(next);
    if (next) void dispatch({ kind: "pty.sources", action: "list" });
  }
  let label = t("repo.change");
  if (props.compare) label = t("repo.choose");
  let name = sources?.roots.find((s) => s.key === props.root)?.name;
  if (props.root === "all") name = t("repo.all");
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <ToolButton
          className="min-w-7 w-auto max-w-[min(132px,20cqw)] gap-1 px-1"
          label={label}
          disabled={!connected}
          active={open}
        >
          <Folders />
          {name && <span className="truncate text-xs">{name}</span>}
        </ToolButton>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 max-w-[90vw] p-1 text-xs">
        <Choices key={String(sources?.generation)} {...props} close={() => change(false)} />
      </PopoverContent>
    </Popover>
  );
}
