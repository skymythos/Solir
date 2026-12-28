import assert from "node:assert/strict";
import test from "node:test";
import { activeDriverSocket, desktopControl } from "./cua-desktop-control.mjs";
import {
  anonymousSubmission,
  discoveryOff,
  enterAnonymousProvider,
  prepareSkillDiscovery,
  providerRejection,
  revokeSkillDiscovery,
  savedProvider,
  visibleSettingsSection,
} from "./cua-journeys-settings.mjs";

function element(label, role = "AXStaticText", enabled = true) {
  return { role, label, enabled, value: "" };
}

function button(label) {
  return element(label, "AXButton");
}

function desktopSection(status, ax = "Not allowed", screen = "Not allowed") {
  return [
    element("Ready"),
    element("Desktop Control"),
    element("Desktop Control", "AXCheckBox"),
    element(status),
    element("Standard"),
    element("Accessibility:"),
    element(ax),
    element("Screen Recording:"),
    element(screen),
    element("Other settings", "AXHeading"),
    element("Ready"),
    element("Other setting", "AXSwitch"),
  ];
}

test("Desktop Control requires both grants before reporting a usable driver", () => {
  for (const [ax, screen] of [
    ["Not allowed", "Not allowed"],
    ["Allowed", "Not allowed"],
    ["Not allowed", "Allowed"],
  ]) {
    assert.equal(desktopControl(desktopSection("Ready", ax, screen), true), null);
    const card = desktopSection("Permissions required", ax, screen);
    assert.equal(desktopControl(card, true)?.control, card[2]);
    assert.equal(desktopControl(card, false), null);
  }
  assert.equal(
    desktopControl(desktopSection("Ready", "Allowed", "Allowed"), true)?.readiness,
    "Ready"
  );
  assert.equal(
    desktopControl(desktopSection("Permissions required", "Allowed", "Allowed"), true),
    null
  );
  assert.equal(desktopControl(desktopSection("Off"), false)?.readiness, "Off");
});

test("Desktop Control fails closed on ambiguous or incomplete in-card evidence", () => {
  for (const change of [
    (card) => {
      card[2].enabled = false;
    },
    (card) => {
      card[2].label = "Other";
    },
    (card) => {
      card[2].value = "1";
    },
    (card) => {
      card[7].label = "Accessibility:";
    },
    (card) => {
      card[8].role = "AXButton";
    },
    (card) => card.splice(8, 1),
    (card) => card.splice(9, 0, element("Ready")),
    (card) => card.splice(9, 0, element("Desktop Control", "AXSwitch")),
  ]) {
    const card = desktopSection("Off");
    change(card);
    assert.equal(desktopControl(card, false), null);
  }
});

test("an embedded driver must add a distinct socket while preserving the sidecar", () => {
  const daemon = { sockPath: "/run/solird.sock" };
  const driver = { sockPath: "/run/cua.sock" };
  assert.equal(activeDriverSocket([daemon, driver], daemon.sockPath), driver);
  assert.equal(activeDriverSocket([driver, daemon], daemon.sockPath), driver);
  assert.equal(activeDriverSocket([daemon], daemon.sockPath), null);
  assert.equal(activeDriverSocket([driver, driver], daemon.sockPath), null);
  assert.equal(activeDriverSocket([daemon, driver, driver], daemon.sockPath), null);
});

const discovery = element("Local Agent CLI Discovery", "AXSwitch");
const hint = element("Choose an executable manually or enable discovery.");
const scan = button("Re-scan Local CLIs");

test("discovery requires an explicit disabled state before opting in", () => {
  assert.equal(discoveryOff([discovery]), null);
  assert.equal(discoveryOff([discovery, hint, scan]), null);
  assert.equal(discoveryOff([discovery, hint]), discovery);
});

const sidebar = ["New Chat", "Automations", "Agents", "Plugins", "Settings"].map(button);
const safety = button("Safety & Isolation");
const back = button("Back");
const heading = element("Isolated Workspace Protection", "AXHeading");
const models = [safety, back, element("Models & Engines", "AXHeading")];
const off = [safety, back, heading, discovery, hint];
const on = [
  safety,
  back,
  heading,
  discovery,
  element("Opted In"),
  scan,
  element("Claude Code"),
  element("Installed"),
];

test("settings navigation waits for section content before deciding to press Safety", () => {
  assert.equal(visibleSettingsSection([safety, button("Models & Engines")]), null);
  assert.equal(visibleSettingsSection([safety, heading]), null);
  assert.equal(visibleSettingsSection(models), "models");
  assert.equal(visibleSettingsSection(off), "safety");
  assert.equal(visibleSettingsSection(on), "safety");
});

async function checkDiscoveryFlow(screens, actions) {
  let active = 0;
  let snapshot;
  const win = {
    snapshot() {
      snapshot = screens[active].map((item, element_index) => ({ ...item, element_index }));
      return { elements: snapshot };
    },
    press(row) {
      assert.equal(snapshot[row].label, actions[active]);
      snapshot = undefined;
      active += 1;
    },
  };
  await prepareSkillDiscovery({ win });
  await revokeSkillDiscovery({ win });
  assert.equal(active, actions.length);
}

test("the skills group independently enters settings and revokes the grant with fresh rows", async () => {
  const expected = ["Settings", "Safety & Isolation", discovery.label, "Back"];
  await checkDiscoveryFlow(
    [sidebar, models, off, on, sidebar, models, on, off, sidebar],
    [...expected, ...expected]
  );
});

test("re-entering Settings on the remembered safety page revokes without a second section press", async () => {
  await checkDiscoveryFlow(
    [sidebar, models, off, on, sidebar, on, off, sidebar],
    ["Settings", "Safety & Isolation", discovery.label, "Back", "Settings", discovery.label, "Back"]
  );
});

const fixtureEndpoint = "https://maas-qa.invalid/v1";

test("an anonymous save requires the exact fixture endpoint and an enabled submission button", () => {
  const endpoint = { ...element("Endpoint URL", "AXTextField"), value: fixtureEndpoint };
  const save = button("Save & Connect");
  assert.equal(anonymousSubmission([endpoint, save]), save);
  assert.equal(
    anonymousSubmission([{ ...endpoint, value: fixtureEndpoint + "/other" }, save]),
    null
  );
  assert.equal(anonymousSubmission([endpoint, { ...save, enabled: false }]), null);
  assert.equal(anonymousSubmission([save]), null);
});

test("anonymous provider setup never acts on the API key field", async () => {
  const endpoint = element("Endpoint URL", "AXTextField");
  const secret = element("API Key", "AXSecureTextField");
  const save = button("Save & Connect");
  const screens = [
    [button("Models & Engines")],
    [element("Claude Code"), button("Custom Provider")],
    [secret, endpoint, { ...save, enabled: false }],
    [save, secret, { ...endpoint, value: fixtureEndpoint }],
  ];
  const actions = [];
  const win = {
    snapshot() {
      const elements = screens[actions.length].map((item, element_index) => ({
        ...item,
        element_index,
      }));
      return { elements };
    },
    press(row) {
      actions.push(screens[actions.length][row].label);
    },
    typeText(row, value) {
      actions.push([screens[actions.length][row].label, value]);
    },
  };
  await enterAnonymousProvider({ win });
  assert.deepEqual(actions, [
    "Models & Engines",
    "Custom Provider",
    ["Endpoint URL", fixtureEndpoint],
    "Save & Connect",
  ]);
});

test("only the explicit rejection for the fixture domain can be pressed", () => {
  const reject = button("Reject");
  const prompt = element("Network access · maas-qa.invalid");
  assert.equal(providerRejection([prompt, reject, button("Approve")]), reject);
  assert.equal(providerRejection([element("Network access · unrelated.invalid"), reject]), null);
  assert.equal(providerRejection([prompt, button("Approve"), reject]), null);
  assert.equal(providerRejection([prompt, { ...reject, enabled: false }]), null);
});

test("provider removal waits for the saved host with zero models and no pending approval", () => {
  const remove = button("Remove");
  const saved = button("Custom MaaS 0 models https://maas-qa.invalid/v1");
  assert.equal(savedProvider([saved, remove]), remove);
  assert.equal(savedProvider([saved, remove, button("Reject")]), null);
  assert.equal(
    savedProvider([element("Custom MaaS"), element("https://maas-qa.invalid/v1"), remove]),
    null
  );
  assert.equal(
    savedProvider([button("Custom MaaS 10 models https://maas-qa.invalid"), remove]),
    null
  );
  assert.equal(
    savedProvider([button("Custom MaaS 0 models https://maas-qa.invalid.test"), remove]),
    null
  );
});
