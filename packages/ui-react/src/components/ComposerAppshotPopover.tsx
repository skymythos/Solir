import { useState } from "react";
import { Camera, Paperclip, Scan, X } from "lucide-react";
import type { AppshotCaptureItem, AppshotModeName } from "@solir/protocol";
import type { IntentDispatcher } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Separator } from "./ui/primitives";

interface DesktopAppshotPayload {
  readonly ok?: boolean;
  readonly mode?: AppshotModeName;
  readonly windowTitle?: string;
  readonly appName?: string;
  readonly screenshotDataUrl?: string | null;
  readonly axTreeSummary?: string | null;
  readonly axTreeText?: string | null;
}

interface DesktopDelightAppshotApi {
  readonly captureAppshot?: (
    mode: AppshotModeName,
    targetTitle?: string
  ) => Promise<DesktopAppshotPayload>;
}

interface GlobalAppshotHost {
  readonly solirElectron?: { readonly desktopDelight?: DesktopDelightAppshotApi };
  readonly solirElectronBridge?: { readonly desktopDelight?: DesktopDelightAppshotApi };
}

const APPSHOT_MODES: ReadonlyArray<{
  readonly mode: AppshotModeName;
  readonly labelKey: MessageKey;
}> = [
  { mode: "both", labelKey: "appshot.modeBoth" },
  { mode: "screenshot", labelKey: "appshot.modeScreenshot" },
  { mode: "ax_tree", labelKey: "appshot.modeAxTree" },
];

function resolveCaptureAppshotFn(): DesktopDelightAppshotApi["captureAppshot"] {
  const host = globalThis as GlobalAppshotHost;
  if (typeof host.solirElectron?.desktopDelight?.captureAppshot === "function") {
    return host.solirElectron.desktopDelight.captureAppshot;
  }
  if (typeof host.solirElectronBridge?.desktopDelight?.captureAppshot === "function") {
    return host.solirElectronBridge.desktopDelight.captureAppshot;
  }
  return undefined;
}

function resolveFallbackWindowTitle(): string {
  if (typeof document !== "undefined" && document.title.trim()) {
    return document.title.trim();
  }
  return "Solir";
}

function resolveOptionalText(raw: string | null | undefined): string | undefined {
  if (typeof raw === "string" && raw.trim()) return raw;
  return undefined;
}

function triggerButtonClass(hasCapture: boolean): string {
  if (hasCapture) {
    return "bg-primary/10 text-primary hover:bg-primary/15";
  }
  return "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground";
}

function modeButtonClass(active: boolean): string {
  if (active) {
    return "border-primary/40 bg-primary/15 font-medium text-primary";
  }
  return "border-border bg-secondary/45 text-muted-foreground hover:bg-secondary hover:text-foreground";
}

async function runDesktopAppshotCapture(
  captureFn: NonNullable<DesktopDelightAppshotApi["captureAppshot"]>,
  mode: AppshotModeName,
  dispatch: IntentDispatcher["dispatch"]
): Promise<void> {
  const result = await captureFn(mode);
  if (result.ok === false) return;
  const axTreeText = resolveOptionalText(result.axTreeText ?? result.axTreeSummary);
  await dispatch({
    kind: "appshot.recordCapture",
    windowTitle: resolveOptionalText(result.windowTitle) ?? resolveFallbackWindowTitle(),
    appName: resolveOptionalText(result.appName) ?? "Solir",
    mode: result.mode ?? mode,
    screenshotDataUrl: resolveOptionalText(result.screenshotDataUrl),
    axTreeText,
  });
}

function AppshotPreview({ capture }: { readonly capture: AppshotCaptureItem | null }) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  if (!capture) {
    return (
      <p className="m-0 rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
        {t("appshot.emptyHint")}
      </p>
    );
  }

  return (
    <div className="space-y-2" data-testid="solir-appshot-preview">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs font-medium text-foreground">
          {capture.windowTitle}
        </span>
        <button
          type="button"
          aria-label={t("common.close")}
          onClick={() => void dispatch({ kind: "appshot.clear" })}
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      </div>
      {Boolean(capture.screenshotDataUrl) && (
        <img
          src={capture.screenshotDataUrl}
          alt={capture.windowTitle}
          className="max-h-28 w-full rounded-md border border-border object-cover"
        />
      )}
      {Boolean(capture.axTreeText) && (
        <pre className="m-0 max-h-24 overflow-auto rounded-md border border-border bg-secondary/50 p-2 font-mono text-[10.5px] leading-snug text-foreground/85">
          {capture.axTreeText}
        </pre>
      )}
      <Button
        type="button"
        size="sm"
        className="h-7 w-full gap-1 text-xs"
        onClick={() => void dispatch({ kind: "appshot.attachToComposer" })}
      >
        <Paperclip className="size-3" />
        <span>{t("appshot.attachAction")}</span>
      </Button>
    </div>
  );
}

export function ComposerAppshotPopover() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const appshotMode = useSlice((s) => s.appshotMode);
  const latestAppshot = useSlice((s) => s.latestAppshot);
  const [capturing, setCapturing] = useState(false);

  const handleCapture = async () => {
    if (capturing) return;
    const captureFn = resolveCaptureAppshotFn();
    if (!captureFn) {
      void dispatch({
        kind: "appshot.recordCapture",
        windowTitle: resolveFallbackWindowTitle(),
        appName: "Solir",
        mode: appshotMode,
        axTreeText: "AXWindow: Solir",
      });
      return;
    }
    setCapturing(true);
    try {
      await runDesktopAppshotCapture(captureFn, appshotMode, dispatch);
    } finally {
      setCapturing(false);
    }
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("appshot.buttonLabel")}
          title={t("appshot.buttonLabel")}
          data-testid="solir-appshot-trigger"
          className={cn(
            "inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors",
            triggerButtonClass(Boolean(latestAppshot))
          )}
        >
          <Camera className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-2.5 p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Scan className="size-3.5 text-primary" />
          <span>{t("appshot.title")}</span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {APPSHOT_MODES.map((item) => (
            <button
              key={item.mode}
              type="button"
              aria-pressed={appshotMode === item.mode}
              data-appshot-mode={item.mode}
              onClick={() => void dispatch({ kind: "appshot.setMode", mode: item.mode })}
              className={cn(
                "w-full cursor-pointer rounded-md border px-2.5 py-1.5 text-left text-[11.5px] transition-colors",
                modeButtonClass(appshotMode === item.mode)
              )}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={capturing}
          className="h-7 w-full gap-1.5 text-xs"
          onClick={() => void handleCapture()}
        >
          <Camera className="size-3" />
          <span>{t("appshot.captureAction")}</span>
        </Button>
        <Separator />
        <AppshotPreview capture={latestAppshot} />
      </PopoverContent>
    </Popover>
  );
}
