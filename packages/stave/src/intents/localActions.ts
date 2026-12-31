import type { AppIntent } from "./types";
import { dedicatedDecision } from "../types/maas";
import { failExternalField, reqStr, type RawIntentObject } from "./externalFields";

const localOnly = (o: RawIntentObject): never => failExternalField(String(o.kind), "external");

export const LOCAL_ACTIONS = {
  "maas.connectDecisionProvider": localOnly,
  "maas.refreshDecisions": localOnly,
  "maas.setDecisionPolicy": localOnly,
  "composer.markup": localOnly,
  "composer.references": localOnly,
  "composer.prediction": localOnly,
  "ui.showPredictions": localOnly,
  "project.threads": localOnly,
  "project.threadOptions": localOnly,
  "project.startThreads": localOnly,
  "project.selectThread": localOnly,
  "project.returnThread": localOnly,
  "project.resolveThread": localOnly,
  "project.coordinationRefresh": localOnly,
  "project.coordinationMode": localOnly,
  "project.coordinationSave": localOnly,
  "project.coordinationResolve": localOnly,
  "session.processes": localOnly,
  "session.workspace": localOnly,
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

export function addressesDecisionProvider(intent: AppIntent) {
  if (intent.kind === "secrets.check")
    return intent.keys.some((k) => k.trim().startsWith("maas:decision-"));
  if (intent.kind === "secrets.set" || intent.kind === "secrets.delete")
    return intent.key.trim().startsWith("maas:decision-");
  if (intent.kind === "maas.upsertProvider") return dedicatedDecision(intent.id?.trim() ?? "");
  if (
    intent.kind.startsWith("maas.") &&
    "providerId" in intent &&
    typeof intent.providerId === "string"
  )
    return dedicatedDecision(intent.providerId.trim());
  return false;
}
