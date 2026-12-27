import { useCallback, useState } from "react";
import { CheckAuthRequestSchema, CheckAuthResponseSchema, ClefOp } from "@solir/protocol";
import { useSlice, useStaveGraph } from "../primitives/StaveContext";

const checkingConnection = "checking";

type ConnectionState = {
  key: string;
  status: "ready" | "failed" | "disconnected";
  profileHome: string;
};

export function useRuntimeConnection() {
  const graph = useStaveGraph();
  const id = useSlice((s) => s.activeSessionId);
  const profile = useSlice(
    (s) =>
      s.sessions.find((session) => session.id === s.activeSessionId)?.sandboxProfileId ||
      s.sandbox?.activeProfileId
  );
  const root = useSlice((s) => s.sandbox?.rootPath);
  const enabled = useSlice(
    (s) =>
      s.runtimeMode === "live" &&
      s.selectedCli === "agy" &&
      s.clis.some((cli) => cli.id === "agy" && cli.found && cli.enabled)
  );
  const busy = useSlice((s) => s.isStreaming || s.composerSending || Boolean(s.composerReview));
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ConnectionState>();
  const key = JSON.stringify([id, profile, root, attempt]);
  const connectionRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      if (!enabled || busy) {
        setResult(undefined);
        return;
      }
      let current = true;
      void graph.clef
        .call({
          op: ClefOp.SANDBOX_CHECK_AUTH,
          reqSchema: CheckAuthRequestSchema,
          reqInit: { sessionId: id, toolId: "agy" },
          resSchema: CheckAuthResponseSchema,
        })
        .then(({ ready, loginHome }) => {
          if (!current) return;
          let status: ConnectionState["status"] = "disconnected";
          if (ready) status = "ready";
          setResult({ key, status, profileHome: loginHome });
        })
        .catch(() => {
          if (current) setResult({ key, status: "failed", profileHome: "" });
        });
      return () => {
        current = false;
      };
    },
    [enabled, busy, graph, id, key]
  );
  if (!enabled || busy || (result?.key === key && result.status === "ready"))
    return { connectionRef, connection: null };
  if (result?.key !== key)
    return { connectionRef, connection: { status: checkingConnection } as const };
  return { connectionRef, connection: { ...result, retry: () => setAttempt((n) => n + 1) } };
}
