import { useState } from "react";
import type { SubagentActivityItem } from "@solir/protocol";
import { Square } from "lucide-react";
import { useSlice, useDispatch } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { Button } from "../ui/button";
import { SUBAGENT_STATUS_META } from "../conversation/SubagentInspectorSections";
import { SubagentInspectorDrawer } from "../conversation/SubagentInspectorDrawer";

function useManagedAgents() {
  const dispatch = useDispatch();
  const sid = useSlice((s) => s.activeSessionId);
  const rows = useSlice((s) => s.subagentsBySession[sid]);
  const sessions = useSlice((s) => s.sessions);
  const managed = (rows ?? []).filter(
    (agent) =>
      agent.runId &&
      ["running", "waiting_approval"].includes(agent.status) &&
      sessions.some(
        (x) =>
          x.parentSessionId === sid &&
          x.id === agent.childSessionId &&
          x.latestRun?.runId === agent.runId &&
          !x.sshHostId &&
          x.executionEnv !== "remote"
      )
  );
  const stop = (item: SubagentActivityItem) =>
    void dispatch({
      kind: "session.processes",
      action: "stop-agent",
      sessionId: sid,
      processId: item.childSessionId,
      revision: item.runId,
    });
  return { rows, managed, stop };
}

export function ProcessAgents() {
  const { rows, managed, stop } = useManagedAgents();
  const { t } = useI18n();
  const [selected, setSelected] = useState("");
  if (!rows?.length) return null;
  const inspected = rows.find((x) => x.id === selected) ?? null;
  return (
    <section className="mt-2 border-t border-border pt-2">
      <header className="flex items-center justify-between gap-2 py-1.5">
        <h3 className="text-[13px] font-medium">{t("process.agents")}</h3>
        {managed.length > 1 && (
          <Button size="sm" variant="ghost" onClick={() => managed.forEach(stop)}>
            {t("process.stopAgents")}
          </Button>
        )}
      </header>
      {rows.map((item) => (
        <div key={item.id} className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg py-2 text-left text-[13px] hover:bg-secondary"
            onClick={() => setSelected(item.id)}
          >
            <span className="min-w-0 flex-1 truncate">
              {item.role || item.summary || item.toolId}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {t(SUBAGENT_STATUS_META[item.status].labelKey, { count: 1 })}
            </span>
          </button>
          {managed.includes(item) && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("process.stopAgent")}
              title={t("process.stopAgent")}
              onClick={() => stop(item)}
            >
              <Square />
            </Button>
          )}
        </div>
      ))}
      <SubagentInspectorDrawer item={inspected} onClose={() => setSelected("")} />
    </section>
  );
}
