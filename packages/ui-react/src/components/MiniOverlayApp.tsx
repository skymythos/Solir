import { useState, type FormEvent, type KeyboardEvent } from "react";
import { Activity, ArrowUp, ShieldAlert } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { SolirLogoMark } from "./SolirLogoMark";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/primitives";

interface DesktopDelightOverlayApi {
  readonly submitOverlayPrompt?: (prompt: string) => Promise<void> | void;
}

interface GlobalOverlayHost {
  readonly solirElectron?: { readonly desktopDelight?: DesktopDelightOverlayApi };
  readonly solirElectronBridge?: { readonly desktopDelight?: DesktopDelightOverlayApi };
}

function resolveSubmitOverlayPromptFn(): DesktopDelightOverlayApi["submitOverlayPrompt"] {
  const host = globalThis as GlobalOverlayHost;
  if (typeof host.solirElectron?.desktopDelight?.submitOverlayPrompt === "function") {
    return host.solirElectron.desktopDelight.submitOverlayPrompt;
  }
  if (typeof host.solirElectronBridge?.desktopDelight?.submitOverlayPrompt === "function") {
    return host.solirElectronBridge.desktopDelight.submitOverlayPrompt;
  }
  return undefined;
}

function countActiveRuns(
  streamingBySession: Readonly<Record<string, boolean>>,
  isStreaming: boolean
): number {
  let count = 0;
  for (const running of Object.values(streamingBySession)) {
    if (running) count += 1;
  }
  if (count === 0 && isStreaming) return 1;
  return count;
}

function countPendingApprovals(
  approvalsById: Readonly<Record<string, { readonly status: string }>>
): number {
  let count = 0;
  for (const item of Object.values(approvalsById)) {
    if (item.status === "pending") count += 1;
  }
  return count;
}

function activeRunsBadgeVariant(count: number): "default" | "outline" {
  if (count > 0) return "default";
  return "outline";
}

function pendingApprovalsBadgeVariant(count: number): "warn" | "outline" {
  if (count > 0) return "warn";
  return "outline";
}

export function MiniOverlayApp() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeRuns = useSlice((s) => countActiveRuns(s.streamingBySession, s.isStreaming));
  const pendingApprovals = useSlice((s) => countPendingApprovals(s.approvalsById));
  const [prompt, setPrompt] = useState("");

  const submitCurrentPrompt = () => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    setPrompt("");
    const submitFn = resolveSubmitOverlayPromptFn();
    if (submitFn) {
      void Promise.resolve(submitFn(trimmed));
      return;
    }
    void dispatch({ kind: "composer.seedDraft", text: trimmed, switchToChat: true });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submitCurrentPrompt();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.key !== "Enter") return;
    event.preventDefault();
    submitCurrentPrompt();
  };

  return (
    <div
      data-testid="solir-mini-overlay"
      className="flex h-full w-full items-center justify-center bg-transparent p-3"
    >
      <div className="w-full max-w-[600px] space-y-2.5 rounded-2xl border border-border bg-card/95 p-3 shadow-xl backdrop-blur-md">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <SolirLogoMark className="size-4 text-primary" />
            <span>{t("nav.solir")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Badge
              variant={activeRunsBadgeVariant(activeRuns)}
              data-testid="solir-overlay-active-runs"
            >
              <Activity className="size-3" />
              <span>{t("overlay.activeRuns")}</span>
              <span>{activeRuns}</span>
            </Badge>
            <Badge
              variant={pendingApprovalsBadgeVariant(pendingApprovals)}
              data-testid="solir-overlay-pending-approvals"
            >
              <ShieldAlert className="size-3" />
              <span>{t("overlay.pendingApprovals")}</span>
              <span>{pendingApprovals}</span>
            </Badge>
          </div>
        </div>
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <Input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t("overlay.placeholder")}
            aria-label={t("overlay.placeholder")}
            className="h-9 flex-1 text-[13.5px]"
          />
          <Button
            type="submit"
            size="icon"
            disabled={!prompt.trim()}
            aria-label={t("composer.send")}
            className="h-9 w-9 shrink-0 rounded-xl"
          >
            <ArrowUp className="size-4" />
          </Button>
        </form>
      </div>
    </div>
  );
}
