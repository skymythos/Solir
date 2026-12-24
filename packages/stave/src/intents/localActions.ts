import { failExternalField, reqStr, type RawIntentObject } from "./externalFields";

function localOnly(o: RawIntentObject): never {
  return failExternalField(String(o.kind), "external");
}

export const LOCAL_ACTIONS = {
  "composer.references": localOnly,
  "session.processes": localOnly,
  "session.goal": localOnly,
  "session.queueRecover": localOnly,
  "githubPr.review": localOnly,
  "conversation.resources": localOnly,
  "ui.toggleSummary": localOnly,
  "conversation.find": localOnly,
  "sidechat.open": localOnly,
  "sidechat.close": localOnly,
  "sidechat.append": localOnly,
  "review.snapshot": localOnly,
  "history.action": localOnly,
  "viewer.switch": localOnly,
  "navigation.settings": localOnly,
  "navigation.query": localOnly,
  "navigation.dismiss": localOnly,
  "navigation.choose": localOnly,
  "navigation.history": localOnly,
  "project.inspect": (o: RawIntentObject) => ({
    kind: "project.inspect" as const,
    dir: reqStr(o, "dir", "project.inspect"),
  }),
  "composer.setMode": localOnly,
  "composer.setRole": localOnly,
  "composer.cancelSend": localOnly,
  "composer.confirmSend": localOnly,
};
