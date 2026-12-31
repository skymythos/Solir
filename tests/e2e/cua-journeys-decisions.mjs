import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findElement, takeShot, waitForView, waitPress } from "./cua-ax-helpers.mjs";

const buttons = {
  settings: /^Settings$/i,
  configure: /^Configure$/i,
  add: /^Add provider$/i,
  reconnect: /^Add key$/i,
  cancel: /^Cancel$/i,
  remove: /^Remove$/i,
  back: /^Back$/i,
};
const provider = "decision-typesafe-qa";
const providerName = "TypeSafe QA";
const removal = /Removing this provider turns off/i;

export function seedDecisionSettings(home) {
  const meta = join(home, "meta");
  mkdirSync(meta, { recursive: true });
  const rule = { provider, mode: "shadow", model: "jev-latest" };
  const decisions = { revision: 1, policies: { "": { routing: rule, pr_review: rule } } };
  const base = "https://api.typesafe.ai";
  const maasProviders = [
    {
      id: provider,
      name: providerName,
      enabled: true,
      baseUrl: base + "/v1",
      rootUrl: base,
      v1Url: base + "/v1",
      connectorType: "decision",
      gatewayKind: "generic",
    },
  ];
  writeFileSync(join(meta, "gateway_state.json"), JSON.stringify({ maasProviders, decisions }), {
    flag: "wx",
    mode: 0o600,
  });
}

function storedPolicy(ctx, revision, mode) {
  const state = JSON.parse(readFileSync(join(ctx.home, "meta", "gateway_state.json"), "utf8"));
  const rules = state.decisions?.policies?.[""];
  if (
    !rules ||
    state.decisions.revision !== revision ||
    rules.routing.mode !== mode ||
    rules.pr_review.mode !== mode
  )
    throw new Error("Unexpected persisted decision policy");
  const present = state.maasProviders?.some((p) => p.id === provider) ?? false;
  if (present !== (mode === "shadow")) throw new Error("Unexpected decision service state");
}

function button(name) {
  return { role: "AXButton", text: buttons[name] };
}

function action(ctx, name, ready) {
  return waitPress(ctx, button(name), name, ready);
}

function displayed(els, name) {
  return findElement(els, button(name));
}

function savedService(els) {
  return (
    displayed(els, "remove") &&
    displayed(els, "reconnect") &&
    findElement(els, { text: /Paused until you add an API key/i }) &&
    findElement(els, { text: providerName }) &&
    !findElement(els, { text: removal })
  );
}

function noService(els) {
  return (
    displayed(els, "add") &&
    !displayed(els, "remove") &&
    !findElement(els, { text: providerName }) &&
    findElement(els, { text: /Off by default/i })
  );
}

async function confirmRemoval(ctx) {
  await action(
    ctx,
    "remove",
    (els) => findElement(els, { text: removal }) && displayed(els, "cancel")
  );
}

export async function runDecisionSettings(ctx) {
  await action(ctx, "settings", (els) => displayed(els, "configure"));
  await action(ctx, "configure", savedService);
  storedPolicy(ctx, 1, "shadow");
  takeShot(ctx, "17c-decisions-before");
  await action(
    ctx,
    "reconnect",
    (els) =>
      findElement(els, { text: /Saving a key resumes saved rules/i }) && displayed(els, "cancel")
  );
  await action(ctx, "cancel", savedService);
  storedPolicy(ctx, 1, "shadow");
  await action(
    ctx,
    "add",
    (els) => findElement(els, { text: /api\.typesafe\.ai/i }) && displayed(els, "cancel")
  );
  await action(ctx, "cancel", (els) => displayed(els, "add"));
  await confirmRemoval(ctx);
  await action(ctx, "cancel", savedService);
  storedPolicy(ctx, 1, "shadow");
  await confirmRemoval(ctx);
  takeShot(ctx, "17d-decisions-choice");
  await action(ctx, "remove", noService);
  await action(ctx, "back", (els) => !displayed(els, "configure") && displayed(els, "settings"));
  await action(ctx, "settings", (els) => displayed(els, "configure"));
  await action(ctx, "configure");
  await waitForView(ctx, "Both saved rules are off", noService);
  storedPolicy(ctx, 2, "off");
  takeShot(ctx, "17e-decisions-after");
  return {
    status: "PASS",
    keyMode: "missing",
    loadedShadowRoutes: 2,
    cancelled: true,
    reconnectCancelled: true,
    reopened: true,
    removed: true,
    disabledRoutes: 2,
  };
}
