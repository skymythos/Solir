import { AppReview } from "./AppReview";
import { useState } from "react";
import { AppWindow, Pause, PanelRightOpen, RefreshCw } from "lucide-react";
import type { StreamBlock } from "@solir/protocol";
import type { WorkspaceTabDescriptor } from "@solir/stave";
import { useBlock, useDispatch, useSlice } from "../primitives/StaveContext";
import type { AppSource } from "../lib/appProtocol";
import { useAppFrame, useAppSource } from "../primitives/appFrame";
import { useI18n } from "../i18n";
import { Button } from "./ui/button";
import { cn } from "../lib/utils";
import { ToolButton } from "./workbench/ToolChrome";

type ResourceProps = { readonly block: StreamBlock; readonly wide?: boolean };
export function AppResourceTab({ tab }: { readonly tab: WorkspaceTabDescriptor }) {
  const block = useBlock(tab.targetId ?? "");
  const active = useSlice((s) => s.activeSessionId);
  const { t } = useI18n();
  if (block?.sessionId !== active || !block || block.meta?.toolKind !== "mcp_app")
    return <p className="m-auto text-xs text-muted-foreground">{t("appFrame.unavailable")}</p>;
  return <AppResourceCard key={block.id} block={block} wide />;
}

export function AppResourceCard({ block, wide = false }: ResourceProps) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [open, setOpen] = useState(wide);
  const [attempt, reload] = useState(0);
  const id = "app:" + block.id;
  const focused = useSlice((s) => s.activeWorkspaceTabId === id && s.workbenchOpen);
  const active = useSlice((s) => s.activeSessionId === block.sessionId);
  const title = block.title || t("appFrame.title");
  const available = resourceAvailable(active, wide, focused);
  const running = available && open;
  function expand() {
    setOpen(false);
    void dispatch({
      kind: "workspaceTab.upsert",
      activate: true,
      tab: {
        id,
        kind: "app-resource",
        order: 0,
        targetId: block.id,
        title,
        sessionId: block.sessionId,
      },
    });
  }
  return (
    <section
      className={cn(
        "flex min-h-0 min-w-0 flex-col rounded-xl border border-border bg-card text-sm",
        resourceClasses[String(wide)]
      )}
    >
      <header className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        <AppWindow className="mx-1 size-4 shrink-0 text-muted-foreground" />
        <span className="mr-auto min-w-0 truncate text-xs font-medium">{title}</span>
        {running && (
          <>
            <ToolButton label={t("appFrame.reload")} onClick={() => reload((n) => n + 1)}>
              <RefreshCw />
            </ToolButton>
            <ToolButton label={t("appFrame.pause")} onClick={() => setOpen(false)}>
              <Pause />
            </ToolButton>
          </>
        )}
        {!wide && (
          <ToolButton disabled={!active} label={t("appFrame.open")} onClick={expand}>
            <PanelRightOpen />
          </ToolButton>
        )}
      </header>
      {!running && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-3">
          <p className="mr-auto line-clamp-3 min-w-0 flex-1 text-xs text-pretty text-muted-foreground">
            {block.content || t("appFrame.isolated")}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!available}
            onClick={() => setOpen(true)}
          >
            {t("appFrame.start")}
          </Button>
        </div>
      )}
      {running && (
        <ResourceBody
          key={[block.sessionId, block.id, block.meta?.attachmentUri, attempt].join(":")}
          block={block}
          wide={wide}
          retry={() => reload((n) => n + 1)}
        />
      )}
    </section>
  );
}

type Body = ResourceProps & { retry: () => void };
function ResourceBody(props: Body) {
  const source = useAppSource(props.block);
  const { t } = useI18n();
  if (source === undefined)
    return (
      <output className="m-auto p-4 text-xs text-muted-foreground">{t("appFrame.loading")}</output>
    );
  if (!source) return <Failure retry={props.retry} />;
  return <ConnectedApp {...props} source={source} />;
}
function Failure({ retry, timeout }: { retry: () => void; timeout?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="m-auto flex flex-wrap items-center gap-2 p-3 text-xs text-muted-foreground">
      <span role="alert">{(timeout && t("appFrame.timeout")) || t("appFrame.failed")}</span>
      <Button variant="outline" size="sm" type="button" onClick={retry}>
        {t("media.retry")}
      </Button>
    </div>
  );
}
function ConnectedApp({ source, wide = false, retry, block }: Body & { source: AppSource }) {
  const { t } = useI18n();
  const { height, review, clear, status, mount } = useAppFrame(source, wide);
  if (status === "timeout") return <Failure retry={retry} timeout />;
  return (
    <div className={cn("relative flex min-h-0 flex-col", wide && "flex-1")}>
      {status === "loading" && (
        <output className="absolute inset-0 z-10 grid place-items-center bg-card text-xs text-muted-foreground">
          {t("appFrame.loading")}
        </output>
      )}
      <iframe
        ref={mount}
        title={t("appFrame.resource", { name: block.title || source.uri })}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; payment 'none'"
        inert={!!review}
        style={{ height }}
        className={cn("w-full min-w-0 rounded-b-xl border-0", wide && "min-h-0 flex-1")}
      />
      {review && <AppReview request={review} block={block} clear={clear} />}
    </div>
  );
}

const resourceClasses: Record<string, string> = { true: "flex-1", false: "my-2" };
function resourceAvailable(active: boolean, wide: boolean, focused: boolean) {
  return active && (wide || !focused);
}
