import { ArrowDownLeft, GitPullRequest, RefreshCw } from "lucide-react";
import type { SessionSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { PluginBrandIcon } from "./PluginBrandIcon";

const pollNowAction = "poll_now";

function formatShortPRLabel(rawUrl: string): string {
  const match = rawUrl.match(/\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  if (!match) return rawUrl;
  return `${match[1]}/${match[2]}#${match[3]}`;
}

function formatReturnRoutePluginLabel(pluginId: string | undefined): string {
  if (!pluginId) return "IM";
  if (pluginId.startsWith("solir.")) {
    return pluginId.slice("solir.".length);
  }
  return pluginId;
}

function resolveIntegrationVisible(session: SessionSummary | undefined): boolean {
  if (!session) return false;
  if (session.returnRouteActive) return true;
  return (session.boundPrUrls?.length ?? 0) > 0;
}

export function SessionIntegrationBar() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const sessions = useSlice((s) => s.sessions);
  const activeSession = sessions.find((item) => item.id === activeSessionId);

  if (!resolveIntegrationVisible(activeSession) || !activeSession) {
    return null;
  }

  const prUrls = activeSession.boundPrUrls ?? [];
  const routePluginLabel = formatReturnRoutePluginLabel(activeSession.returnRoutePluginId);

  return (
    <div
      data-testid="solir-session-integration-bar"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-4 py-1.5 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        {activeSession.returnRouteActive && (
          <div className="flex items-center gap-1.5">
            <Badge variant="outline" className="gap-1.5 font-medium">
              <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
              <PluginBrandIcon
                pluginId={activeSession.returnRoutePluginId}
                variant="inline"
                className="size-3.5"
              />
              <span>{t("session.returnRouteActive")}</span>
              <span className="font-mono text-[11px]">{routePluginLabel}</span>
            </Badge>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="solir-takeover-local-btn"
              onClick={() =>
                void dispatch({
                  kind: "session.takeoverLocal",
                  sessionId: activeSession.id,
                })
              }
              className="h-6 gap-1 px-2 text-xs"
            >
              <ArrowDownLeft className="size-3" />
              <span>{t("session.takeoverLocalAction")}</span>
            </Button>
          </div>
        )}

        {prUrls.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {prUrls.map((url) => (
              <Badge key={url} variant="secondary" className="gap-1 font-mono text-[11px]">
                <GitPullRequest className="size-3" />
                <span>{formatShortPRLabel(url)}</span>
              </Badge>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="solir-check-prs-btn"
              onClick={() =>
                void dispatch({
                  kind: "plugins.action",
                  pluginId: "solir.github",
                  panelId: "github-pr-watch",
                  action: pollNowAction,
                  payloadJson: JSON.stringify({ sessionId: activeSession.id }),
                })
              }
              className="h-6 gap-1 px-2 text-xs"
            >
              <RefreshCw className="size-3" />
              <span>{t("session.checkPrsAction")}</span>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
