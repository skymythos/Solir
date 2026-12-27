import { percentScale } from "../../lib/units";
import { useCallback, useState, type MouseEvent } from "react";
import { ArrowLeft, ArrowRight, Braces, Check, Copy, Loader2, Settings2, X } from "lucide-react";
import { useDispatch, useStaveGraph } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { RegisterServer } from "../RegisterServer";
import { languageName } from "../../lib/languages";
import { Button } from "../ui/button";
import { ContextMenuItem, ContextMenuSeparator } from "../ui/context-menu";
import { Popover, PopoverTrigger, PopoverContent } from "../ui/popover";
import { ToolButton } from "../ui/ToolChrome";
import type { FileViewer } from "./useFileViewer";
import type { CodeNavigation } from "./useCodeNavigation";

const actions = [
  { id: "definition", label: "codeNav.definition", key: "F12" },
  { id: "typeDefinition", label: "codeNav.typeDefinition", key: "" },
  { id: "references", label: "codeNav.references", key: "⇧F12" },
  { id: "implementation", label: "codeNav.implementation", key: "" },
] as const;

export function NavigationContextItems({ nav }: { nav: CodeNavigation }) {
  const { t } = useI18n();
  if (!nav.enabled) return null;
  const supported = nav.response?.capabilities;
  if (["paused", "missing", "workspace", "unavailable", "runtime"].includes(nav.status))
    return (
      <>
        <ContextMenuItem disabled>{nav.label}</ContextMenuItem>
        <ContextMenuItem onSelect={nav.settings}>{t("codeNav.settings")}</ContextMenuItem>
        <ContextMenuSeparator />
      </>
    );
  return (
    <>
      {actions
        .filter((a) => !supported?.length || supported.includes(a.id))
        .map((a) => (
          <ContextMenuItem key={a.id} onSelect={() => nav.request(a.id)}>
            {t(a.label)}
            {a.key && <kbd>{a.key}</kbd>}
          </ContextMenuItem>
        ))}
      <ContextMenuSeparator />
    </>
  );
}

export function definitionClick(e: MouseEvent, m: FileViewer) {
  if (!m.navigation.enabled || e.button !== 0 || !(e.target instanceof Element)) return;
  if (!e.target.closest(".cm-content") || !(e.metaKey || e.ctrlKey) || e.shiftKey) return;
  const point = m.tools.current?.point({ x: e.clientX, y: e.clientY });
  if (!point) return;
  e.preventDefault();
  e.stopPropagation();
  m.navigation.request("definition", point);
}

export function CodeHistory({ nav }: { nav: CodeNavigation }) {
  const { t } = useI18n();
  if (!nav.trail) return null;
  return (
    <>
      <ToolButton
        label={t("codeNav.back")}
        onClick={() => nav.move("back")}
        disabled={!nav.trail.back.length}
      >
        <ArrowLeft />
      </ToolButton>
      <ToolButton
        label={t("codeNav.forward")}
        onClick={() => nav.move("forward")}
        disabled={!nav.trail.forward.length}
      >
        <ArrowRight />
      </ToolButton>
    </>
  );
}

function NavigationFooter({ nav, close }: { nav: CodeNavigation; close: () => void }) {
  const { t } = useI18n();
  const language = languageName(t, nav.language ?? "");
  const register = nav.status === "missing" || nav.status === "unavailable";
  const problem = nav.status !== "ready" && nav.status !== "paused";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {register && (
        <Button
          size="sm"
          onClick={() => {
            close();
            nav.register(true);
          }}
        >
          {t("codeNav.registerFor", { language })}
        </Button>
      )}
      {nav.status === "paused" && (
        <Button size="sm" variant="secondary" onClick={nav.settings}>
          {t("codeNav.settings")}
        </Button>
      )}
      {!register && nav.status !== "paused" && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            close();
            nav.request("prepare");
          }}
        >
          {t("codeNav.retry")}
        </Button>
      )}
      {problem && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            close();
            nav.fix();
          }}
        >
          {t("codeNav.fix")}
        </Button>
      )}
    </div>
  );
}

function ServerProgress({ nav }: { nav: CodeNavigation }) {
  const { t } = useI18n();
  const { scheduler } = useStaveGraph();
  const dispatch = useDispatch();
  const response = nav.response;
  const progress = response?.progress;
  const observe = useCallback(
    (element: HTMLProgressElement | null) => {
      if (!element || !response?.progress) return;
      const timer = scheduler.schedule(
        "navigationStatus",
        () => void dispatch({ kind: "navigation.query", action: "status", line: 0, character: 0 })
      );
      return () => timer.cancel();
    },
    [scheduler, dispatch, response]
  );
  if (!progress) return null;
  return (
    <progress
      ref={observe}
      className="h-1.5 w-full accent-foreground"
      aria-label={t("codeNav.progress")}
      value={Number.parseInt(progress, 10)}
      max={percentScale}
    />
  );
}

export function CodeNavigationMenu({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  const nav = m.navigation;
  const [open, setOpen] = useState(false);
  if (!nav.enabled || !nav.language) return null;
  function toggle(next: boolean) {
    setOpen(next);
    if (next && nav.status === "ready") nav.request("status");
  }
  return (
    <>
      <Popover open={open} onOpenChange={toggle}>
        <PopoverTrigger asChild>
          <ToolButton
            ref={nav.attach}
            active={open}
            className="relative"
            label={t("codeNav.title")}
          >
            <ServiceIcon nav={nav} />
          </ToolButton>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label={t("codeNav.title")}
          className="flex w-[min(340px,90vw)] flex-col gap-2 p-3 text-xs"
        >
          <div className="flex items-center gap-1">
            <h3 className="min-w-0 flex-1 text-sm font-medium">{t("codeNav.title")}</h3>
            <ToolButton label={t("codeNav.copy")} onClick={() => m.copy(nav.detail)}>
              <Copy />
            </ToolButton>
            <ToolButton label={t("codeNav.settings")} onClick={nav.settings}>
              <Settings2 />
            </ToolButton>
          </div>
          <output className="wrap-anywhere leading-5 text-muted-foreground">{nav.detail}</output>
          <ServerProgress nav={nav} />
          {nav.status !== "ready" && nav.status !== "waiting" && (
            <NavigationFooter nav={nav} close={() => setOpen(false)} />
          )}
          {nav.status === "ready" && (
            <p className="text-muted-foreground">{t("codeNav.tipHelp")}</p>
          )}
        </PopoverContent>
      </Popover>
      {nav.registering && <RegisterServer initial={nav.language} close={nav.registered} />}
    </>
  );
}

export function NavigationTip({ nav }: { nav: CodeNavigation }) {
  const { t } = useI18n();
  if (!nav.tip || nav.query || !nav.response?.server?.active) return null;
  return (
    <output className="absolute end-4 bottom-4 flex max-w-[calc(100%-2rem)] items-start gap-2 rounded-xl border border-border bg-popover p-2.5 text-xs shadow-lg">
      <Check className="mt-0.5 size-4 shrink-0" />
      <span>
        <span className="block font-medium">{t("codeNav.tip")}</span>
        <span className="text-muted-foreground">{t("codeNav.tipKeys")}</span>
      </span>
      <ToolButton label={t("codeNav.dismiss")} onClick={() => nav.showTip(false)}>
        <X />
      </ToolButton>
    </output>
  );
}

function ServiceIcon({ nav }: { nav: CodeNavigation }) {
  const pending = nav.query && !nav.query.reply && !nav.query.error;
  const server = nav.response?.server;
  return (
    <>
      {pending && <Loader2 className="animate-spin" />}
      {!pending && <Braces />}
      {server?.active && (
        <span className="absolute end-0.5 bottom-1 size-1.5 rounded-full bg-emerald-500" />
      )}
    </>
  );
}
