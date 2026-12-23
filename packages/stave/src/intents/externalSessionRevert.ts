import {
  failExternalField as fail,
  optBool,
  optStr,
  reqBool,
  reqStr,
  type RawIntentObject as Obj,
} from "./externalFields";
import type { SessionRevertAppIntent } from "./sessionRevertTypes";

export type SessionRevertIntentKind = SessionRevertAppIntent["kind"];

function optNum(o: Obj, field: string, kind: string): number | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

export const EXTERNAL_SESSION_REVERT_PARSERS: Readonly<
  Record<SessionRevertIntentKind, (o: Obj) => SessionRevertAppIntent>
> = {
  "session.revert": (o) => ({
    kind: "session.revert",
    sessionId: reqStr(o, "sessionId", "session.revert"),
    checkpointId: optStr(o, "checkpointId", "session.revert"),
    upToSeq: optNum(o, "upToSeq", "session.revert"),
    revertGit: reqBool(o, "revertGit", "session.revert"),
    revertChat: reqBool(o, "revertChat", "session.revert"),
  }),
  "session.loadBlocks": (o) => ({
    kind: "session.loadBlocks",
    sessionId: reqStr(o, "sessionId", "session.loadBlocks"),
    force: optBool(o, "force", "session.loadBlocks"),
    older: optBool(o, "older", "session.loadBlocks"),
  }),
};
