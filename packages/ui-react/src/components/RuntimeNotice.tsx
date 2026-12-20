import { useDispatch, useSlice } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { resolveCliDisplayName } from "./CliBrandIcon";
import { RefreshCw } from "lucide-react";
import { SandboxOtherAccountBox } from "./settings/HostCliDiscoveryParts";
import type { useRuntimeConnection } from "./useRuntimeConnection";

type RuntimeConnection = ReturnType<typeof useRuntimeConnection>["connection"];

function ConnectionNotice({ connection }: { connection: NonNullable<RuntimeConnection> }) {
  const { t } = useI18n();
  if (connection.status === "checking")
    return (
      <output className="mb-2 block px-2 text-xs text-muted-foreground">
        {t("thread.checkConnection")}
      </output>
    );
  let message = t("thread.connectionFailed");
  if (connection.status === "disconnected") message = t("thread.connectRuntime");
  return (
    <div
      data-testid="runtime-connection"
      className="mb-1.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5 px-2 text-xs text-muted-foreground"
    >
      <output className="min-w-0 flex-1">{message}</output>
      {connection.status === "disconnected" && connection.profileHome && (
        <div className="col-span-2 min-w-0">
          <SandboxOtherAccountBox loginHint="agy login" profileHome={connection.profileHome} />
        </div>
      )}
      <button
        type="button"
        aria-label={t("thread.recheck")}
        title={t("thread.recheck")}
        onClick={connection.retry}
        className="col-start-2 row-start-1 shrink-0 rounded-md p-1.5 hover:bg-secondary hover:text-foreground"
      >
        <RefreshCw className="size-3.5" />
      </button>
    </div>
  );
}

export function RuntimeNotice({ connection }: { connection: RuntimeConnection }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const cli = useSlice((s) => s.selectedCli);
  const bound = useSlice((s) => s.sessions.find((v) => v.id === s.activeSessionId));
  const available = useSlice((s) =>
    s.clis.some((c) => c.id === s.selectedCli && c.enabled && c.found)
  );
  const history = useSlice((s) => Boolean(s.blockIdsBySession[s.activeSessionId]?.length));
  const sending = useSlice((s) => s.composerSending || s.isStreaming || Boolean(s.composerReview));
  const missing = useSlice((s) => s.runtimeMode === "live" && !available);
  if (sending) return null;
  if (connection) return <ConnectionNotice connection={connection} />;
  if (missing)
    return (
      <div className="mb-1.5 flex items-center gap-2 px-2 text-xs text-muted-foreground">
        <span>
          {resolveCliDisplayName(cli)} · {t("thread.setup")}
        </span>
        <button
          type="button"
          className="cursor-pointer font-medium text-foreground hover:underline"
          onClick={() => void dispatch({ kind: "nav.setSettingsSection", section: "isolation" })}
        >
          {t("thread.tools")}
        </button>
      </div>
    );
  if (bound?.eventCount && bound.cli !== cli)
    return (
      <output className="block mb-2 px-2 text-center text-xs text-muted-foreground">
        {t("thread.pendingSwitch", { tool: resolveCliDisplayName(cli) })}
      </output>
    );
  if (!bound?.eventCount && !history)
    return (
      <p className="mb-2 px-2 text-center text-[11px] leading-relaxed text-muted-foreground">
        {t("thread.service")}
      </p>
    );
  return null;
}
