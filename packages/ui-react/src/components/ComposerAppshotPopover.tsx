import { useState } from "react";
import { Camera, Paperclip, X } from "lucide-react";
import type { AppshotCaptureItem, AppshotModeName } from "@solir/protocol";
import type { IntentDispatcher } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { extractBase64Payload, registerAttachmentPreview } from "./composerPaste";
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
  return "text-muted-foreground/80 hover:bg-foreground/[0.06] hover:text-foreground";
}

function modeButtonClass(active: boolean): string {
  if (active) {
    return "bg-card font-medium text-foreground shadow-xs";
  }
  return "text-muted-foreground hover:text-foreground";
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

function AppshotPreview({
  capture,
  appshotMode,
}: {
  readonly capture: AppshotCaptureItem | null;
  readonly appshotMode: AppshotModeName;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  if (!capture) {
    return (
      <p className="m-0 text-xs leading-relaxed text-muted-foreground">{t("appshot.emptyHint")}</p>
    );
  }

  const handleAttach = () => {
    if (appshotMode !== "ax_tree" && capture.screenshotDataUrl) {
      const contentBase64 = extractBase64Payload(capture.screenshotDataUrl);
      if (contentBase64) {
        const filename = `${capture.id}.png`;
        registerAttachmentPreview(filename, capture.screenshotDataUrl);
        void dispatch({ kind: "composer.uploadAttachment", filename, contentBase64 });
      }
    }
    void dispatch({ kind: "appshot.attachToComposer" });
  };

  return (
    <div className="space-y-2.5" data-testid="solir-appshot-preview">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs font-medium text-foreground">
          {capture.windowTitle}
        </span>
        <button
          type="button"
          aria-label={t("common.close")}
          onClick={() => void dispatch({ kind: "appshot.clear" })}
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      </div>
      {Boolean(capture.screenshotDataUrl) && (
        <img
          src={capture.screenshotDataUrl}
          alt={capture.windowTitle}
          className="max-h-28 w-full rounded-lg object-cover"
        />
      )}
      {Boolean(capture.axTreeText) && (
        <pre className="m-0 max-h-24 overflow-auto rounded-lg bg-foreground/[0.04] p-2 font-mono text-[10.5px] leading-snug text-foreground/85">
          {capture.axTreeText}
        </pre>
      )}
      <Button type="button" size="sm" className="h-7 w-full gap-1 text-xs" onClick={handleAttach}>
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
            "inline-flex size-7 cursor-pointer items-center justify-center rounded-lg transition-colors",
            triggerButtonClass(Boolean(latestAppshot))
          )}
        >
          <Camera className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3 rounded-2xl p-3.5">
        <div className="text-[13px] font-semibold text-foreground">{t("appshot.title")}</div>
        <div className="grid grid-cols-3 rounded-lg bg-foreground/[0.06] p-0.5">
          {APPSHOT_MODES.map((item) => (
            <button
              key={item.mode}
              type="button"
              aria-pressed={appshotMode === item.mode}
              data-appshot-mode={item.mode}
              onClick={() => void dispatch({ kind: "appshot.setMode", mode: item.mode })}
              className={cn(
                "cursor-pointer truncate rounded-[6px] px-2 py-1 text-center text-[11px] transition-[background-color,color] duration-150",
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
        <AppshotPreview capture={latestAppshot} appshotMode={appshotMode} />
      </PopoverContent>
    </Popover>
  );
}
