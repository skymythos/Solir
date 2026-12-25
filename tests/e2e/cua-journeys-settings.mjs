import { setTimeout as delay } from "node:timers/promises";
import { findControlAfterText, findElement, pollSnapshot } from "./cua-ax-helpers.mjs";
import {
  collectMissingCliNames,
  READ_OPTS,
  takeShot,
  verifyNewProjectLocalClisOnly,
  waitPress,
} from "./cua-journeys-core.mjs";
import { findChildPid, isProcessAlive, listRunSockets } from "./cua-runtime-checks.mjs";

const TOGGLE_ROLES = ["AXButton", "AXCheckBox"];
const SWITCH_ROLES = ["AXCheckBox", "AXSwitch"];

function tryFindChild(parentPid, binaryName) {
  try {
    const pid = findChildPid(parentPid, binaryName);
    if (Number.isSafeInteger(pid) && pid > 0) return pid;
    return null;
  } catch {
    return null;
  }
}

async function waitForExit(pid, signal) {
  for (let i = 0; i < 40; i += 1) {
    if (!isProcessAlive(pid)) return true;
    await delay(100, undefined, { signal });
  }
  return false;
}

export async function runComputerUseJourney(ctx, appPid, home) {
  await waitPress(ctx, { text: "Settings" }, "Settings CU");
  await waitPress(ctx, { text: "Safety & Isolation" }, "Safety & Isolation");
  const initial = await pollSnapshot(
    ctx.win,
    (_, els) => findControlAfterText(els, "Desktop Control", SWITCH_ROLES),
    {
      attempts: 20,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Desktop Control switch",
    }
  );
  ctx.win.press(initial.result.row);
  await pollSnapshot(ctx.win, (_, els) => findElement(els, { text: /^Ready$/ }), {
    attempts: 35,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Desktop Control Ready status",
  });
  const cuaPid = tryFindChild(appPid, "cua-driver");
  if (!cuaPid) throw new Error("Embedded cua-driver child process did not start");
  const activeSockets = listRunSockets(home);
  if (activeSockets.length !== 2) {
    throw new Error(
      "Expected 2 sockets when Desktop Control is ready, got " + activeSockets.length
    );
  }
  takeShot(ctx, "14-computer-use-ready");

  const disable = await pollSnapshot(
    ctx.win,
    (_, els) => findControlAfterText(els, "Desktop Control", SWITCH_ROLES),
    {
      attempts: 20,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Desktop Control switch off",
    }
  );
  ctx.win.press(disable.result.row);
  await pollSnapshot(ctx.win, (_, els) => findElement(els, { text: /^Off$/ }), {
    attempts: 30,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Desktop Control Off status",
  });
  const exited = await waitForExit(cuaPid, ctx.signal);
  if (!exited) throw new Error("Embedded cua-driver did not exit when disabled");
  const stoppedSockets = listRunSockets(home);
  if (stoppedSockets.length !== 1) {
    throw new Error(
      "Expected 1 socket after disabling Desktop Control, got " + stoppedSockets.length
    );
  }
  takeShot(ctx, "15-computer-use-off");
  return { status: "PASS", cuaPid, exitedOnDisable: true, socketsActive: 2, socketsStopped: 1 };
}

function tryFillApiKey(ctx, row, value) {
  try {
    ctx.win.typeText(row, value);
    return "typeText";
  } catch {
    try {
      ctx.win.setValue(row, value);
      return "setValue";
    } catch {
      ctx.gaps.push(
        "API Key secure field refused background text entry; saved provider without key."
      );
      return "skipped";
    }
  }
}

async function readSettledMissingCliNames(ctx) {
  await waitPress(ctx, { text: "Safety & Isolation" }, "Safety & Isolation settled");
  const settledDiscovery = takeShot(ctx, "17b0-host-cli-discovery-settled");
  return collectMissingCliNames(settledDiscovery.elements);
}

export async function runModelManagementJourney(ctx) {
  await waitPress(
    ctx,
    { role: SWITCH_ROLES, text: "Local Agent CLI Discovery" },
    "Enable CLI Discovery"
  );
  await pollSnapshot(
    ctx.win,
    (_, els) =>
      findElement(els, { role: "AXButton", text: "Re-scan Local CLIs" }) &&
      findElement(els, { text: "Claude Code" }) &&
      findElement(els, { text: "Installed" }),
    {
      attempts: 30,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Claude Code installed after CLI discovery",
    }
  );
  takeShot(ctx, "16-host-cli-discovery");

  await waitPress(ctx, { text: "Models & Engines" }, "Models & Engines");
  await pollSnapshot(ctx.win, (_, els) => findElement(els, { text: "Claude Code" }), {
    attempts: 20,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Claude Code routing card",
  });
  await waitPress(ctx, { role: TOGGLE_ROLES, text: /Custom Provider/i }, "Custom Provider");
  const urlSnap = await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { role: "AXTextField", text: "Endpoint URL" }),
    {
      attempts: 20,
      intervalMs: 200,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Endpoint URL field",
    }
  );
  ctx.win.typeText(urlSnap.result.row, "https://maas-qa.example.com/v1");
  const keySnap = await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { role: ["AXTextField", "AXSecureTextField"], text: "API Key" }),
    { attempts: 20, intervalMs: 200, signal: ctx.signal, read: READ_OPTS, label: "API Key field" }
  );
  const keyMode = tryFillApiKey(ctx, keySnap.result.row, "sk-solir-qa-secret-123456");
  await waitPress(ctx, { role: "AXButton", text: "Save & Connect" }, "Save & Connect");
  await waitPress(
    ctx,
    { role: "AXButton", text: /maas-qa\.example\.com/i },
    "Open egress approval"
  );
  takeShot(ctx, "17a-maas-egress-approval");
  await waitPress(ctx, { role: "AXButton", text: /^Reject$/i }, "Reject egress");
  await pollSnapshot(
    ctx.win,
    (_, els) =>
      findElement(els, { text: /Custom MaaS/i }) &&
      findElement(els, { text: /maas-qa\.example\.com/i }) &&
      findElement(els, { role: "AXButton", text: "Remove" }),
    {
      attempts: 30,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Saved Custom MaaS provider",
    }
  );
  takeShot(ctx, "17-maas-provider-saved");
  await waitPress(ctx, { role: "AXButton", text: "Remove" }, "Remove provider");
  await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { text: /No custom providers added yet/i }),
    {
      attempts: 20,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Custom MaaS provider removed",
    }
  );
  const missingCliNames = await readSettledMissingCliNames(ctx);
  await waitPress(ctx, { text: "Back" }, "Back from Settings");
  await verifyNewProjectLocalClisOnly(ctx, missingCliNames);
  return {
    status: "PASS",
    providerUrl: "https://maas-qa.example.com/v1",
    egressRejected: true,
    missingCliNames,
    keyMode,
  };
}
