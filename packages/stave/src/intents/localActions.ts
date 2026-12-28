import { failExternalField, reqStr, type RawIntentObject } from "./externalFields";

function localOnly(o: RawIntentObject): never {
  return failExternalField(String(o.kind), "external");
}

export const LOCAL_ACTIONS = {
  "composer.markup": localOnly,
  "composer.references": localOnly,
  "composer.prediction": localOnly,
  "ui.showPredictions": localOnly,
  "project.threads": localOnly,
  "project.threadOptions": localOnly,
  "project.startThreads": localOnly,
  "project.returnThread": localOnly,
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
  "history.select": localOnly,
  "conversation.export": localOnly,
  "conversation.open": localOnly,
  "session.notes": localOnly,
  "composer.ide": localOnly,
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
