import { findElement, takeShot, waitPress } from "./cua-ax-helpers.mjs";

const TOGGLES = ["AXButton", "AXCheckBox"];
const SHOW_TABS = { role: TOGGLES, text: /Show tabs|Toggle Workbench/i };
const SEARCH = { role: "AXTextField", text: /^Search files or enter a URL$/i };
const ADDRESS = { role: "AXTextField", text: "Browser address bar" };
const ANNOTATE = { role: TOGGLES, text: /Toggle AI page annotation mode/i };
const EXIT = { role: TOGGLES, text: /^Exit annotation mode$/i };

export function fixtureLink(url) {
  return { role: "AXButton", text: new RegExp("^Open " + RegExp.escape(url) + "$") };
}

const SAFARI_WEBKIT_UA =
  /\bAppleWebKit\/605\.1\.15\b.*\bVersion\/\d+\.\d+(?:\.\d+)?\s+Safari\/605\.1\.15$/u;

export function loadedPage(els, fixture, previousHits) {
  const hits = fixture.getHits();
  if (hits <= previousHits) return false;
  if (typeof fixture.getUserAgent === "function" && !SAFARI_WEBKIT_UA.test(fixture.getUserAgent()))
    return false;
  return Boolean(
    findElement(els, ADDRESS) &&
    findElement(els, { role: "AXButton", text: /^Reload page$/i }) &&
    findElement(els, {
      role: ["AXRadioButton", "AXTab"],
      text: new RegExp("^Solir Local Browser Proof #" + hits + "$"),
    })
  );
}

async function loadFixture(ctx, fixture) {
  await waitPress(ctx, SHOW_TABS, "Open Workbench launcher", (els) => findElement(els, SEARCH));
  takeShot(ctx, "22-browser-launcher");
  const input = await waitPress(
    ctx,
    { role: "AXButton", text: /^Browser$/ },
    "Open empty browser",
    (els) =>
      !findElement(els, ADDRESS) &&
      findElement(els, { role: ["AXButton", "AXPopUpButton"], text: /^Private Sandbox$/ }) &&
      findElement(els, SEARCH)
  );
  takeShot(ctx, "22-browser-new-tab");
  const before = fixture.getHits();
  ctx.win.typeText(input.result.row, fixture.url);
  await waitPress(ctx, fixtureLink(fixture.url), "Navigate to local browser fixture", (els) =>
    loadedPage(els, fixture, before)
  );
  takeShot(ctx, "23-embedded-browser-loaded");
}

export async function runEmbeddedBrowserJourney(ctx, fixture) {
  await loadFixture(ctx, fixture);
  await waitPress(ctx, ANNOTATE, "Enter browser annotation", (els) => findElement(els, EXIT));
  takeShot(ctx, "24-embedded-browser-controls");
  await waitPress(
    ctx,
    EXIT,
    "Exit browser annotation",
    (els) => findElement(els, ANNOTATE) && !findElement(els, EXIT)
  );
  await waitPress(
    ctx,
    { role: TOGGLES, text: /Hide tabs|Close Workbench/i },
    "Close Workbench browser",
    (els) => findElement(els, SHOW_TABS) && !findElement(els, ADDRESS)
  );
  return { status: "PASS", url: fixture.url, hits: fixture.getHits(), annotationExited: true };
}
