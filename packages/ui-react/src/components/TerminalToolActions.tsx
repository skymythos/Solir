import type { StreamBlock } from "@solir/protocol";
import { Activity, ChevronDown, ChevronRight, ClipboardCopy, ClipboardList } from "lucide-react";
import { useStaveGraph, useSlice } from "../primitives/StaveContext";
import { useI18n, type TranslateFn } from "../i18n";
import { Button } from "./ui/button";
import { CopyButton } from "./CopyButton";

function InspectProcess({ block }: { readonly block: StreamBlock }) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const local = useSlice(
    (s) =>
      s.activeSessionId === block.sessionId &&
      s.sessions.some(
        (row) =>
          row.id === block.sessionId &&
          !row.archived &&
          !row.sshHostId &&
          row.executionEnv !== "remote" &&
          row.cli === "codex"
      )
  );
  if (!local) return null;
  const open = async () => {
    const viewKey = graph.getState().sessionViewKey;
    await graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "processes" });
    const state = graph.getState();
    if (state.sessionViewKey !== viewKey || state.workbenchTab !== "processes") return;
    await graph.dispatcher.dispatch({
      kind: "tool.adjust",
      viewKey,
      tabId: state.activeWorkspaceTabId,
      options: { focus: block.id },
    });
  };
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      title={t("activity.processes")}
      aria-label={t("activity.processes")}
      onClick={() => void open()}
    >
      <Activity />
    </Button>
  );
}

function ToolChevron({
  canExpand,
  expanded,
}: {
  readonly canExpand: boolean;
  readonly expanded: boolean;
}) {
  if (!canExpand) return null;
  if (expanded) return <ChevronDown className="size-3.5" />;
  return <ChevronRight className="size-3.5" />;
}

interface TerminalHeaderActionsProps {
  readonly block: StreamBlock;
  readonly commandText: string;
  readonly output: string;
  readonly durationText: string;
  readonly expanded: boolean;
  readonly canExpand: boolean;
  readonly t: TranslateFn;
}

export function TerminalHeaderActions(p: TerminalHeaderActionsProps) {
  return (
    <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
      <div className="flex gap-0.5 transition-opacity group-hover/tool:opacity-100 focus-within:opacity-100 [@media(hover:hover)]:opacity-0">
        {p.commandText && p.block.id.startsWith("blk-tool-") && <InspectProcess block={p.block} />}
        {p.commandText && (
          <CopyButton
            content={p.commandText}
            icon={ClipboardCopy}
            label={p.t("stream.copyCommand")}
          />
        )}
        {p.output && (
          <CopyButton content={p.output} icon={ClipboardList} label={p.t("stream.copyOutput")} />
        )}
      </div>
      {!p.expanded && p.durationText && (
        <span className="font-mono text-[10.5px] tabular-nums">{p.durationText}</span>
      )}
      <ToolChevron canExpand={p.canExpand} expanded={p.expanded} />
    </div>
  );
}
