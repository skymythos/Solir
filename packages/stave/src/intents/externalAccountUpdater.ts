import {
  optBool,
  optStr,
  reqBool,
  reqStr,
  type RawIntentObject as Obj,
  optNum,
  optStrArray,
} from "./externalFields";
import type { AccountUpdaterAppIntent } from "./accountUpdaterTypes";

export type AccountUpdaterIntentKind = AccountUpdaterAppIntent["kind"];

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
