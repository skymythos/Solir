import { useRef, useState } from "react";
import { Mic, Sparkles, Square } from "lucide-react";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { DictationDictionarySection } from "./ComposerDictationDictionary";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Separator, Textarea } from "./ui/primitives";

interface LiveDictationEventPayload {
  readonly type: "ready" | "partial" | "final" | "stopped" | "error";
  readonly text?: string;
  readonly error?: string;
}

interface DesktopDictationBridge {
  readonly startLiveDictation?: (
    locale?: string
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly stopLiveDictation?: () => Promise<void>;
  readonly onDictationEvent?: (cb: (ev: LiveDictationEventPayload) => void) => () => void;
}

interface GlobalDictationHost {
  readonly solirElectron?: { readonly desktopDelight?: DesktopDictationBridge };
  readonly solirElectronBridge?: { readonly desktopDelight?: DesktopDictationBridge };
}

function resolveDictationBridge(): DesktopDictationBridge | null {
  const host = globalThis as GlobalDictationHost;
  if (host.solirElectron?.desktopDelight?.startLiveDictation) {
    return host.solirElectron.desktopDelight;
  }
  if (host.solirElectronBridge?.desktopDelight?.startLiveDictation) {
    return host.solirElectronBridge.desktopDelight;
  }
  return null;
}

function triggerButtonClass(active: boolean): string {
  if (active) {
    return "bg-primary/12 text-primary hover:bg-primary/18";
  }
  return "text-muted-foreground/80 hover:bg-foreground/[0.06] hover:text-foreground";
}

function LiveCaptureBar({
  listening,
  liveError,
  onToggle,
}: {
  readonly listening: boolean;
  readonly liveError: string | null;
  readonly onToggle: () => void;
}) {
  const { t } = useI18n();
  let variant: "destructive" | "secondary" = "secondary";
  let label = t("dictation.startRecording");
  if (listening) {
    variant = "destructive";
    label = t("dictation.stopRecording");
  }
  return (
    <div className="space-y-1.5">
      <Button
        type="button"
        size="sm"
        variant={variant}
        data-testid="solir-dictation-record-btn"
        className="h-7 w-full gap-1.5 text-xs"
        onClick={onToggle}
      >
        {listening && <Square className="size-3 fill-current" />}
        {!listening && <Mic className="size-3" />}
        <span>{label}</span>
      </Button>
      {listening && (
        <div className="flex items-center gap-1.5 text-[11px] text-primary">
          <span className="size-1.5 animate-pulse rounded-full bg-destructive" aria-hidden="true" />
          <span>{t("dictation.listeningStatus")}</span>
        </div>
      )}
      {Boolean(liveError) && (
        <p className="m-0 text-[11px] leading-snug text-muted-foreground">{liveError}</p>
      )}
    </div>
  );
}

function useLiveCapture(
  bridge: DesktopDictationBridge | null,
  locale: string,
  fallbackError: string,
  onText: (text: string) => void
) {
  const [listening, setListening] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);

  const stopCapture = () => {
    unsubRef.current?.();
    unsubRef.current = null;
    setListening(false);
    void bridge?.stopLiveDictation?.();
  };

  const toggleCapture = async () => {
    if (listening) {
      stopCapture();
      return;
    }
    if (!bridge?.startLiveDictation) return;
    setLiveError(null);
    unsubRef.current?.();
    unsubRef.current =
      bridge.onDictationEvent?.((ev) => {
        if ((ev.type === "partial" || ev.type === "final") && ev.text) onText(ev.text);
        if (ev.type === "error") {
          setLiveError(fallbackError);
          setListening(false);
        }
        if (ev.type === "stopped") setListening(false);
      }) ?? null;
    const res = await bridge.startLiveDictation(locale);
    if (!res.ok) {
      setLiveError(fallbackError);
      unsubRef.current?.();
      unsubRef.current = null;
      return;
    }
    setListening(true);
  };

  return { listening, liveError, stopCapture, toggleCapture };
}

export function ComposerDictationPopover() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const dictationDictionary = useSlice((s) => s.dictationDictionary);
  const dictationActive = useSlice((s) => s.dictationActive);
  const resolvedLocale = useSlice((s) => s.resolvedLocale);
  const [transcript, setTranscript] = useState("");
  const bridge = resolveDictationBridge();
  const capture = useLiveCapture(
    bridge,
    resolvedLocale,
    t("dictation.errorFallback"),
    setTranscript
  );

  const handleApply = () => {
    const clean = transcript.trim();
    if (!clean) return;
    capture.stopCapture();
    void dispatch({ kind: "dictation.applyTranscript", transcript: clean });
    setTranscript("");
  };

  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) capture.stopCapture();
        void dispatch({ kind: "dictation.setActive", active: open });
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("dictation.buttonLabel")}
          title={t("dictation.buttonLabel")}
          data-testid="solir-dictation-trigger"
          className={cn(
            "inline-flex size-7 cursor-pointer items-center justify-center rounded-lg transition-colors",
            triggerButtonClass(dictationActive || capture.listening)
          )}
        >
          <Mic className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3 rounded-2xl p-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-[13px] font-semibold text-foreground">{t("dictation.title")}</span>
          <span
            data-testid="solir-dictation-offline-badge"
            className="text-[11px] text-muted-foreground"
          >
            {t("dictation.offlineBadge")}
          </span>
        </div>
        {bridge !== null && (
          <LiveCaptureBar
            listening={capture.listening}
            liveError={capture.liveError}
            onToggle={() => void capture.toggleCapture()}
          />
        )}
        <div className="space-y-2">
          <Textarea
            rows={2}
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder={t("dictation.inputPlaceholder")}
            aria-label={t("dictation.inputPlaceholder")}
            className="min-h-[56px] rounded-xl border border-border/75 bg-background/70 px-2.5 py-2 text-xs"
          />
          <Button
            type="button"
            size="sm"
            disabled={!transcript.trim()}
            className="h-7 w-full gap-1 text-xs"
            onClick={handleApply}
          >
            <Sparkles className="size-3" />
            <span>{t("dictation.applyAction")}</span>
          </Button>
        </div>
        <Separator />
        <DictationDictionarySection dictionary={dictationDictionary} />
      </PopoverContent>
    </Popover>
  );
}
