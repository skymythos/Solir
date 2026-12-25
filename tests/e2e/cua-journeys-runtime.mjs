import { findAllElements, findElement, pollSnapshot } from "./cua-ax-helpers.mjs";
import { READ_OPTS, ensureClaudeRuntime, takeShot, waitPress } from "./cua-journeys-core.mjs";

const TOGGLE_ROLES = ["AXButton", "AXCheckBox"];
const HOST_SKILL_CANDIDATES = [
  "impeccable",
  "cua-driver",
  "personal-development",
  "codegraph-navigator",
];

function findDiscoveredSkill(els) {
  for (const name of HOST_SKILL_CANDIDATES) {
    if (findElement(els, { text: name })) return name;
  }
  return null;
}

export async function runSkillsAndChatJourney(ctx) {
  await waitPress(ctx, { text: "Plugins" }, "Plugins skills");
  await waitPress(
    ctx,
    { role: ["AXRadioButton", "AXTab", "AXButton"], text: "Skills & Tools" },
    "Skills & Tools"
  );
  const skillSnap = await pollSnapshot(ctx.win, (_, els) => findDiscoveredSkill(els), {
    attempts: 30,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Discovered host skill in Skills & Tools",
  });
  const skillName = skillSnap.result;
  takeShot(ctx, "18-plugins-skills-tools");

  await waitPress(ctx, { text: "New Chat" }, "New Chat for skill");
  await ensureClaudeRuntime(ctx);
  const inputSnap = await pollSnapshot(
    ctx.win,
    (_, els) =>
      findElement(els, { role: ["AXTextArea", "AXTextField"], text: /Ask anything|Ask Solir/i }),
    { attempts: 20, intervalMs: 250, signal: ctx.signal, read: READ_OPTS, label: "Composer input" }
  );
  ctx.win.typeText(inputSnap.result.row, "/" + skillName);
  await waitPress(ctx, { role: "AXButton", text: new RegExp(skillName, "i") }, "Mount slash skill");
  await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { role: "AXButton", text: "Remove " + skillName }),
    {
      attempts: 20,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Mounted skill pill",
    }
  );
  takeShot(ctx, "19-skill-mounted");

  const promptInput = await pollSnapshot(
    ctx.win,
    (_, els) =>
      findElement(els, { role: ["AXTextArea", "AXTextField"], text: /Ask anything|Ask Solir/i }),
    {
      attempts: 20,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Composer input for chat",
    }
  );
  ctx.win.typeText(promptInput.result.row, "CHAT_SKILL_CHECK: verify skill prompt");
  await waitPress(ctx, { role: "AXButton", text: "Send message" }, "Send chat message");
  const expected = "SOLIR_CHAT_OK skill=" + skillName + " mounted_body=verified";
  await pollSnapshot(ctx.win, (_, els) => findElement(els, { text: expected }), {
    attempts: 40,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Streamed chat reply with mounted skill proof",
  });
  takeShot(ctx, "20-chat-streamed-reply");
  return { status: "PASS", skillName, expectedReply: expected };
}

export async function runSuperAgentJourney(ctx) {
  const projectSnap = await pollSnapshot(
    ctx.win,
    (_, els) => {
      const matches = findAllElements(els, { role: "AXButton", text: /sample-repo/i });
      if (matches.length >= 2) return matches[1];
      return matches[0] ?? null;
    },
    {
      attempts: 20,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "sample-repo coordinator row",
    }
  );
  ctx.win.press(projectSnap.result.row);
  const modeSnap = await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { text: "Project access" }),
    {
      attempts: 20,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Project coordinator mode selector",
    }
  );
  if (findElement(modeSnap.elements, { text: /^Read only$/i })) {
    ctx.win.press(modeSnap.result.row);
    takeShot(ctx, "20b-mode-menu-open");
    await waitPress(ctx, { text: /^Auto-dispatch/i }, "Select Auto-dispatch");
  }
  await pollSnapshot(ctx.win, (_, els) => !findElement(els, { text: /^Read only$/i }), {
    attempts: 20,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Auto-dispatch mode active",
  });
  await ensureClaudeRuntime(ctx);
  const inputSnap = await pollSnapshot(
    ctx.win,
    (_, els) =>
      findElement(els, { role: ["AXTextArea", "AXTextField"], text: /Ask anything|Ask Solir/i }),
    {
      attempts: 20,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Coordinator composer",
    }
  );
  ctx.win.typeText(inputSnap.result.row, "SUPER_AGENT_DISPATCH: audit sample-repo modules");
  await waitPress(ctx, { role: "AXButton", text: "Send message" }, "Send coordinator prompt");
  await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { text: "SOLIR_COORDINATOR_DISPATCHED" }),
    {
      attempts: 50,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Coordinator dispatch reply",
    }
  );
  takeShot(ctx, "21-super-agent-coordinator");
  await waitPress(ctx, { role: TOGGLE_ROLES, text: "Tasks Overview" }, "Tasks Overview");
  await pollSnapshot(ctx.win, (_, els) => findElement(els, { text: "Audit sample-repo modules" }), {
    attempts: 30,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Delegated sub-thread on Tasks Overview",
  });
  takeShot(ctx, "22-super-agent-tasks-overview");
  return { status: "PASS", dispatchedTitle: "Audit sample-repo modules" };
}

export async function runEmbeddedBrowserJourney(ctx, browserFixture) {
  const openView = await waitPress(
    ctx,
    { role: TOGGLE_ROLES, text: /Show tabs|Toggle Workbench/i },
    "Open Workbench browser"
  );
  let addrEl = findElement(openView.elements, {
    role: "AXTextField",
    text: "Browser address bar",
  });
  if (!addrEl) {
    await waitPress(ctx, { text: /^Browser$/i }, "Activate Browser tab");
  }
  const addrInitial = await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { role: "AXTextField", text: "Browser address bar" }),
    {
      attempts: 15,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Browser address bar",
    }
  );
  ctx.win.typeText(addrInitial.result.row, browserFixture.url);
  await waitPress(
    ctx,
    { role: "AXButton", text: new RegExp("127\\.0\\.0\\.1:" + browserFixture.port) },
    "Select browser URL suggestion"
  );
  await pollSnapshot(
    ctx.win,
    (_, els) => {
      if (browserFixture.getHits() < 1) return null;
      return findElement(els, { role: "AXButton", text: "Reload page" });
    },
    {
      attempts: 40,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Browser fixture loaded",
    }
  );
  takeShot(ctx, "23-embedded-browser-loaded");
  await waitPress(
    ctx,
    { role: TOGGLE_ROLES, text: /Toggle AI page annotation mode/i },
    "Toggle browser annotation"
  );
  await pollSnapshot(ctx.win, (_, els) => findElement(els, { text: /Exit annotation mode/i }), {
    attempts: 20,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Browser annotation toolbar",
  });
  takeShot(ctx, "24-embedded-browser-controls");
  await waitPress(
    ctx,
    { role: TOGGLE_ROLES, text: /Exit annotation mode/i },
    "Exit browser annotation"
  );
  await waitPress(
    ctx,
    { role: TOGGLE_ROLES, text: /Hide tabs|Close Workbench/i },
    "Close Workbench browser"
  );
  return { status: "PASS", url: browserFixture.url, hits: browserFixture.getHits() };
}
