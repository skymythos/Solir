import { useState } from "react";
import type { SessionProcess } from "@solir/protocol";
import { Activity, ChevronDown, RefreshCw, Square, SquareTerminal } from "lucide-react";
import { useProcessMonitor } from "../../primitives/useProcessMonitor";
import { useSlice, useDispatch, useBlock } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ProcessAgents } from "./ProcessAgents";
import { useToolView } from "../ui/ToolChrome";

function ProcessOutput({ item }: { readonly item: SessionProcess }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const current = useBlock(item.blockId);
  const id = current?.id;
  const output = current?.content || item.output;
  const jump = () => {
    void dispatch({ kind: "workspace.setLayoutMode", mode: "chat" });
    void dispatch({ kind: "conversation.find", action: "jump", blockId: id });
  };
  return (
    <div className="mb-2 space-y-2 rounded-xl bg-secondary/50 p-2.5 text-xs">
      <div className="flex items-center justify-between text-muted-foreground">
        <span>{t("process.output")}</span>
        {id && (
          <button type="button" className="cursor-pointer hover:text-foreground" onClick={jump}>
            {t("activity.jump")}
          </button>
        )}
      </div>
      <pre className="solir-thin-scroll max-h-64 overflow-auto font-mono text-[11.5px] leading-5 whitespace-pre-wrap select-text [overflow-wrap:anywhere]">
        {output || t("process.noOutput")}
      </pre>
    </div>
  );
}

function Metrics({ item }: { readonly item: SessionProcess }) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 flex-wrap gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
      {item.pid !== undefined && <span>{t("process.pid", { value: item.pid.toString() })}</span>}
      {item.cpu !== undefined && <span>{t("process.cpu", { value: item.cpu.toFixed(1) })}</span>}
      {item.memoryKb !== undefined && (
        <span>{t("process.memory", { value: Math.round(Number(item.memoryKb) / 1024) })}</span>
      )}
    </div>
  );
}

function scrollToProcess(row: HTMLDivElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

function ProcessRow({
  item,
  stop,
  disabled,
}: {
  readonly item: SessionProcess;
  readonly disabled: boolean;
  readonly stop: () => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { options, adjust } = useToolView();
  const focused = Boolean(item.blockId) && item.blockId === options.focus;
  let ref;
  if (focused) ref = scrollToProcess;
  const open = focused || expanded;
  const toggle = () => {
    if (focused) adjust({ focus: "" });
    setExpanded(!open);
  };
  return (
    <div ref={ref} className="min-w-0">
      <div className="flex items-start gap-1 py-2.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
        >
          <SquareTerminal className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1 space-y-1">
            <code title={item.command} className="block truncate text-[13px]">
              {item.command}
            </code>
            <span className="block truncate text-xs text-muted-foreground" title={item.cwd}>
              {item.cwd}
            </span>
            <Metrics item={item} />
          </div>
          <ChevronDown
            className={cn("mt-1 size-3.5 shrink-0 text-muted-foreground", open && "rotate-180")}
          />
        </button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t("process.stop")}
          title={t("process.stop")}
          onClick={stop}
          disabled={disabled}
        >
          <Square />
        </Button>
      </div>
      {open && <ProcessOutput item={item} />}
    </div>
  );
}

function useProcesses() {
  const dispatch = useDispatch();
  const sid = useSlice((s) => s.activeSessionId);
  const state = useSlice((s) => s.processesBySession[s.activeSessionId]);
  const rows = state?.snapshot?.processes;
  const locked = !!state?.busy || state?.failed;
  const run = (action: "list" | "stop" | "stop-all", processId?: string) =>
    void dispatch({
      kind: "session.processes",
      action,
      sessionId: sid,
      processId,
      revision: state?.snapshot?.revision,
    });
  return { sid, state, rows, locked, run };
}
function ProcessHeader({ model }: { model: ReturnType<typeof useProcesses> }) {
  const { sid, state, rows, locked, run } = model;
  const { t } = useI18n();
  return (
    <header className="flex items-center gap-2 py-1">
      <Activity className="size-4 shrink-0" />
      <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium">{t("activity.processes")}</h2>
      {!!rows?.length && (
        <Button size="sm" variant="ghost" disabled={locked} onClick={() => run("stop-all")}>
          {t("process.stopAll")}
        </Button>
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t("process.refresh")}
        title={t("process.refresh")}
        disabled={!sid || !!state?.busy}
        onClick={() => run("list")}
      >
        <RefreshCw className={cn(state?.busy && "animate-spin")} />
      </Button>
    </header>
  );
}

function ProcessStatus({ model }: { model: ReturnType<typeof useProcesses> }) {
  const { state, rows } = model;
  const { t } = useI18n();
  if (state?.failed)
    return (
      <p role="alert" className="py-2 text-xs text-destructive">
        {t("process.error")}
      </p>
    );
  if (rows?.length) return null;
  let label = t("process.none");
  if (state?.snapshot?.available) label = t("process.empty");
  if (state?.busy) label = t("activity.loading");
  return <p className="px-4 py-8 text-center text-sm text-muted-foreground">{label}</p>;
}
export function BackgroundProcesses() {
  const ref = useProcessMonitor();
  const model = useProcesses();
  const { rows, locked, run } = model;
  return (
    <div
      ref={ref}
      data-testid="solir-processes"
      className="solir-thin-scroll min-h-0 flex-1 overflow-auto px-2 pb-4"
    >
      <ProcessHeader model={model} />
      <ProcessStatus model={model} />
      <div className="divide-y divide-border/60">
        {rows?.map((item) => (
          <ProcessRow
            key={item.processId}
            item={item}
            stop={() => run("stop", item.processId)}
            disabled={!!locked}
          />
        ))}
      </div>
      <ProcessAgents />
    </div>
  );
}
