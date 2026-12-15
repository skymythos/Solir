import {
  failExternalField as fail,
  optBool,
  optStr,
  reqBool,
  reqStr,
  reqStrArray,
  type RawIntentObject as Obj,
} from "./externalFields";
import type { AccountUpdaterAppIntent } from "./accountUpdaterTypes";

export type AccountUpdaterIntentKind = AccountUpdaterAppIntent["kind"];

function optNum(o: Obj, field: string, kind: string): number | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

function optStrArray(o: Obj, field: string, kind: string): readonly string[] | undefined {
  if (o[field] === undefined) return undefined;
  return reqStrArray(o, field, kind);
}

export const EXTERNAL_ACCOUNT_UPDATER_PARSERS: Readonly<
  Record<AccountUpdaterIntentKind, (o: Obj) => AccountUpdaterAppIntent>
> = {
  "sandbox.profileList": () => ({ kind: "sandbox.profileList" }),
  "sandbox.profileUpsert": (o) => ({
    kind: "sandbox.profileUpsert",
    id: optStr(o, "id", "sandbox.profileUpsert"),
    name: reqStr(o, "name", "sandbox.profileUpsert"),
    priority: optNum(o, "priority", "sandbox.profileUpsert"),
    emailHint: optStr(o, "emailHint", "sandbox.profileUpsert"),
  }),
  "sandbox.profileDelete": (o) => ({
    kind: "sandbox.profileDelete",
    id: reqStr(o, "id", "sandbox.profileDelete"),
  }),
  "sandbox.profileSetActive": (o) => ({
    kind: "sandbox.profileSetActive",
    profileId: reqStr(o, "profileId", "sandbox.profileSetActive"),
    sessionId: optStr(o, "sessionId", "sandbox.profileSetActive"),
    resumeAfterSwitch: optBool(o, "resumeAfterSwitch", "sandbox.profileSetActive"),
  }),
  "sandbox.profileSetFailover": (o) => ({
    kind: "sandbox.profileSetFailover",
    toolId: reqStr(o, "toolId", "sandbox.profileSetFailover"),
    autoSwitch: reqBool(o, "autoSwitch", "sandbox.profileSetFailover"),
    failoverProfileIds: optStrArray(o, "failoverProfileIds", "sandbox.profileSetFailover"),
    defaultCooldownSeconds: optNum(o, "defaultCooldownSeconds", "sandbox.profileSetFailover"),
  }),
  "tools.checkUpdates": (o) => ({
    kind: "tools.checkUpdates",
    toolIds: optStrArray(o, "toolIds", "tools.checkUpdates"),
    forceRefresh: optBool(o, "forceRefresh", "tools.checkUpdates"),
  }),
  "rateLimit.dismiss": (o) => ({
    kind: "rateLimit.dismiss",
    sessionId: reqStr(o, "sessionId", "rateLimit.dismiss"),
  }),
};
