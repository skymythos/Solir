import assert from "node:assert/strict";
import test from "node:test";
import { WORKER_TITLE } from "./cua-fixtures.mjs";
import { fixtureLink, loadedPage } from "./cua-journeys-browser.mjs";
import { findElement } from "./cua-ax-helpers.mjs";
import { autoDispatchSelected, dispatchOption, workerOpenButton } from "./cua-journeys-runtime.mjs";

function control(role, label, enabled = true) {
  return { role, label, enabled, value: "" };
}

test("the coordinator menu exposes its hint as part of the Auto-dispatch option", () => {
  const list = control("AXList", "");
  const hint = control(
    "AXStaticText",
    "Auto-dispatch Each agent uses its own permissions. Resolve requests here."
  );
  const access = control("AXComboBox", "Project access");
  const sidebar = control("AXButton", "Auto-dispatch");
  assert.equal(dispatchOption([sidebar, list, hint]), hint);
  assert.equal(dispatchOption([hint]), null);
  assert.equal(dispatchOption([access, list, hint]), null);
  assert.equal(dispatchOption([list, sidebar, hint]), null);
  assert.equal(dispatchOption([list, control("AXStaticText", "Auto-dispatch disabled")]), null);
  assert.equal(autoDispatchSelected([access, hint]), false);
});

test("Auto-dispatch must be selected on Project access, not merely present in a menu", () => {
  const access = control("AXComboBox", "Project access");
  const dispatch = control("AXStaticText", "Auto-dispatch");
  const read = control("AXStaticText", "Read only");
  assert.equal(autoDispatchSelected([]), false);
  assert.equal(autoDispatchSelected([dispatch]), false);
  assert.equal(autoDispatchSelected([access, read, dispatch]), false);
  assert.equal(autoDispatchSelected([access, dispatch]), true);
});

test("only the matching task card in the active overview can open a worker", () => {
  const trigger = control("AXCheckBox", "Tasks Overview");
  const heading = control("AXHeading", "Tasks Overview");
  const card = control("AXButton", "Done " + WORKER_TITLE + " Direct claude");
  const wrong = control("AXButton", "Review a different task");
  const open = control("AXButton", "Open");
  assert.equal(workerOpenButton([trigger, card, open]), null);
  assert.equal(workerOpenButton([card, heading, wrong, open]), null);
  assert.equal(workerOpenButton([heading, card, wrong, open]), null);
  assert.equal(workerOpenButton([heading, card, control("AXButton", "Open", false)]), null);
  const target = control("AXButton", "Open");
  assert.equal(workerOpenButton([heading, wrong, open, card, target]), target);
});

test("the new-tab launcher selects only the direct fixture URL button", () => {
  const url = "http://127.0.0.1:36541/proof";
  const match = fixtureLink(url);
  const open = control("AXButton", "Open " + url);
  const rejected = [
    control("AXPopUpButton", "Open " + url),
    control("AXButton", "Open " + url + "/other"),
    control("AXButton", "Search the web for " + url),
    control("AXButton", "Open " + url.replaceAll(".", "x")),
  ];
  assert.equal(findElement(rejected, match), null);
  assert.equal(findElement([...rejected, open], match), open);
});

test("an embedded navigation needs a fresh loopback request and matching rendered title", () => {
  const fixture = { getHits: () => 1 };
  const address = control("AXTextField", "Browser address bar");
  const reload = control("AXButton", "Reload page");
  const title = control("AXRadioButton", "Solir Local Browser Proof #1");
  const stale = control("AXRadioButton", "Solir Local Browser Proof #10");
  assert.equal(loadedPage([address, title, reload], fixture, 1), false);
  assert.equal(loadedPage([address, stale, reload], fixture, 0), false);
  assert.equal(loadedPage([address, reload], fixture, 0), false);
  assert.equal(loadedPage([address, title], fixture, 0), false);
  assert.equal(loadedPage([title, reload], fixture, 0), false);
  assert.equal(loadedPage([address, title, reload], fixture, 0), true);
});
