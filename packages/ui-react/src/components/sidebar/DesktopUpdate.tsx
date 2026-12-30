import {
  type KeyboardEventHandler,
  createContext,
  useContext,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ChevronDown, CircleArrowUp, RefreshCw } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ACTION } from "./SidebarNavigation";

export interface DesktopUpdateStatus {
  readonly state: "hidden" | "downloading" | "error" | "ready" | "installing";
  readonly version: string;
  readonly notes: readonly string[];
}

export interface DesktopUpdateHost {
  getSnapshot: () => DesktopUpdateStatus;
  subscribe: (notify: () => void) => () => void;
  install: (version: string) => Promise<void>;
  retry: () => Promise<void>;
}

const UpdateContext = createContext<DesktopUpdateHost | null>(null);
export const DesktopUpdateProvider = UpdateContext.Provider;

export function DesktopUpdate() {
  const host = useContext(UpdateContext);
  if (!host) return null;
  return <UpdateEntry host={host} />;
}

function UpdateEntry({ host }: { host: DesktopUpdateHost }) {
  const status = useSyncExternalStore(host.subscribe, host.getSnapshot);
  const { t } = useI18n();
  const [retrying, setRetrying] = useState(false);
  if (status.state === "error") {
    const retry = async () => {
      if (retrying) return;
      setRetrying(true);
      try {
        await host.retry();
      } catch {
        return;
      } finally {
        setRetrying(false);
      }
    };
    return (
      <button type="button" className={cn(ACTION, "w-full")} disabled={retrying} onClick={retry}>
        <RefreshCw className="size-4 shrink-0" />
        {t("release.retry")}
      </button>
    );
  }
  if (status.state !== "ready" && status.state !== "installing") return null;
  if (!status.version) return null;
  return <ReadyUpdate key={status.version} status={status} install={host.install} />;
}

function ReleaseNotes({
  notes,
  onKeyDown,
}: Pick<DesktopUpdateStatus, "notes"> & { onKeyDown: KeyboardEventHandler<HTMLButtonElement> }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const preview = 3;
  if (!notes.length) return null;
  let visible = notes;
  if (!expanded) visible = notes.slice(0, preview);
  return (
    <>
      <ul className="list-disc space-y-1.5 pl-4 text-[12.5px] leading-[18px] text-foreground/80 marker:text-muted-foreground/65">
        {visible.map((note, index) => (
          <li key={index} className="wrap-anywhere">
            {note}
          </li>
        ))}
      </ul>
      {notes.length > preview && (
        <button
          type="button"
          onKeyDown={onKeyDown}
          aria-expanded={expanded}
          className="mt-2.5 flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded && t("release.less")}
          {!expanded && t("release.more")}
          <ChevronDown className={cn("size-3.5", expanded && "rotate-180")} />
        </button>
      )}
    </>
  );
}

function ReadyUpdate({
  status,
  install,
}: {
  status: DesktopUpdateStatus;
  install: DesktopUpdateHost["install"];
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<"idle" | "pending" | "failed">("idle");
  const { version, notes } = status;
  const pending = action === "pending" || status.state === "installing";
  let label = t("release.ready");
  if (pending) label = t("release.installing");
  const restart = async () => {
    if (pending) return;
    setAction("pending");
    try {
      await install(version);
    } catch {
      setAction("failed");
    }
  };
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dismiss = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const onKeyDown: KeyboardEventHandler<HTMLButtonElement> = (event) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || !open) return;
    event.stopPropagation();
    dismiss();
  };
  return (
    <div className={cn(open && "mb-1 rounded-xl bg-popover/85 shadow-sm ring-1 ring-border/60")}>
      <button
        onKeyDown={onKeyDown}
        ref={trigger}
        type="button"
        aria-label={label + " v" + version}
        aria-expanded={open}
        aria-controls={panelId}
        data-testid="solir-ready-update"
        onClick={() => setOpen(!open)}
        className={cn(ACTION, "w-full active:bg-foreground/10", open && "h-9")}
      >
        <CircleArrowUp className="size-4 shrink-0 text-[var(--ok)]" strokeWidth={1.9} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-xs text-muted-foreground tabular-nums">v{version}</span>
        <ChevronDown
          className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-180")}
        />
      </button>
      <section id={panelId} hidden={!open} aria-label={t("release.title", { version })}>
        {open && (
          <>
            <div className="max-h-[min(32vh,300px)] overflow-y-auto px-3 pb-2.5">
              <ReleaseNotes notes={notes} onKeyDown={onKeyDown} />
              {action === "failed" && (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  {t("release.failed")}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1 border-t border-border/70 p-2">
              <Button
                onKeyDown={onKeyDown}
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={dismiss}
              >
                {t("release.later")}
              </Button>
              <Button
                onKeyDown={onKeyDown}
                type="button"
                size="sm"
                disabled={pending}
                onClick={restart}
              >
                {pending && t("release.installing")}
                {!pending && t("release.restart")}
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
