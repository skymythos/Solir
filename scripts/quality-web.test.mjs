import assert from "node:assert/strict";
import { test } from "node:test";
import { webFindings } from "./quality-web.mjs";

function rules(source, path = "packages/product/src/use.tsx") {
  return webFindings([path], () => source).map((hit) => hit.rule);
}

test("Reads JSX and scripts as code without treating a conditional type or optional chain as a ternary", () => {
  assert.deepEqual(
    rules('type T<A> = A extends never ? true : false; const v = rec?.label ?? "?"'),
    []
  );
  assert.deepEqual(
    rules('const n = <div title={a ? "first" : "other"}>{ok ? <Ready/> : null}</div>'),
    ["ternary", "ternary"]
  );
  assert.deepEqual(rules("return a ? b : c;", "scripts/run.mjs"), ["ternary"]);
  assert.deepEqual(rules("if (a) { throw error; } else { clean(); }"), ["guard-clause-else"]);
  assert.deepEqual(rules("if (a) {} else if (b) {} else if (c) {} else if (d) {}"), [
    "branch-chain",
  ]);
  assert.deepEqual(rules("if (a) show(); else hide();"), []);
  assert.ok(rules("if (a {").includes("parse"));
});

test("Direct, aliased and computed timers stay inside the scheduling boundary", () => {
  for (const code of [
    "globalThis.setTimeout(fn, delay)",
    'const arm = window["setTimeout"]',
    "const {setTimeout: arm} = globalThis",
    'import {setTimeout as wait} from "node:timers/promises"',
    'import * as clock from "../scheduler/clock"; clock.scheduleOnce(period, fn)',
    "const signal = AbortSignal.timeout",
    "await sleep(delay)",
    "client.timeoutMs = seconds",
    "send({timeoutMs})",
    "send({timeout: policy})",
    "class Service { timeoutMs = budget }",
  ])
    assert.ok(rules(code).includes("time-boundary"), code);
  assert.deepEqual(
    rules(
      "interface Packet { timeoutMs: number } const view = <Failure timeout/>; render(packet.timeoutMs);"
    ),
    []
  );
  assert.deepEqual(
    rules(
      "function scheduleOnce(){ globalThis.setTimeout(fn, delay); }",
      "packages/stave/src/scheduler/clock.ts"
    ),
    []
  );
  assert.deepEqual(
    rules("map({ timeoutMs: pb.timeoutMs })", "packages/stave/src/clef/extensibilityMappers.ts"),
    []
  );
});

test("Changing JavaScript or TypeScript module syntax cannot bypass product rules", () => {
  for (const ext of ["js", "jsx", "cjs", "mjs", "ts", "tsx", "cts", "mts"]) {
    const path = "packages/feature/src/view." + ext;
    const code = "setTimeout(resolve, wait); const selected = ok ? a : b;";
    assert.deepEqual(rules(code, path).sort(), ["ternary", "time-boundary", "timer-success"], path);
  }
  assert.deepEqual(rules("const view = <Panel>{ok ? a : b}</Panel>", "apps/a/src/view.jsx"), [
    "ternary",
  ]);
});

test("A scheduled callback cannot supply a success receipt", () => {
  for (const code of [
    'new Promise(done => scheduler.schedule("job", () => done(true)))',
    "new Promise(ack => onExpiry(deadline, ack))",
    "setTimeout(() => resolve(true), time)",
    'function finish(){ store.setState({status: "ready"}) } scheduler.schedule("job", finish)',
    'scheduler.watchClock("second", () => setConnected(true))',
    "onExpiry(at, () => { reply.ok = true })",
  ])
    assert.ok(rules(code).includes("timer-success"), code);
  assert.deepEqual(
    rules(
      'onExpiry(deadline, () => reject(new Error("missing receipt"))); scheduler.schedule("job", () => refresh())'
    ),
    []
  );
});

test("Thresholds, budgets and capacity use meaningful declared limits", () => {
  assert.deepEqual(
    rules(
      "const maxRows = 100; if(rows.length > maxRows) rows.slice(0,maxRows); if(i < 1) return;"
    ),
    []
  );
  assert.deepEqual(rules("const policy = {retryCount: 3, durationMs: 250} as const;"), []);
  assert.deepEqual(
    rules("const req = {retries: 2}; if (10 <= size) queue.slice(0, -24);"),
    Array(3).fill("magic-number")
  );
  assert.deepEqual(
    rules("const limit = 99; function go(){const limit = 2 * 1024; return Date.now() + 5000}"),
    ["magic-number", "magic-number"]
  );
});

test("Discriminants require a closed protocol type or a declared name", () => {
  const closed =
    'type Reply = {status: "ready" | "failed"}; const reply: Reply = {status:"ready"}; if (reply.status === "failed") stop()';
  assert.deepEqual(rules(closed), []);
  const raw =
    'declare let frame: {type:string}; if (frame.type === "init") send({method:"ready"});';
  assert.deepEqual(rules(raw), ["wire-literal", "wire-literal"]);
  assert.deepEqual(
    rules('const message = {action:"delete"}; switch (raw.op){ case "new": stop() }'),
    ["wire-literal", "wire-literal"]
  );
  assert.deepEqual(rules('const kinds = {op: "read"} as const; send({op:kinds.op})'), []);
});

test("The clock exception belongs only to scheduleOnce and expiry accepts a recorded instant", () => {
  const clock = "packages/stave/src/scheduler/clock.ts";
  assert.ok(
    rules("function send(){globalThis.setTimeout(f, delay)}", clock).includes("time-boundary")
  );
  for (const code of [
    'const arm = "setTimeout"; window[arm](fn, interval)',
    "const due=Date.now()+retry; onExpiry(due, retryTask)",
    "send({connectTimeoutMs:budget})",
    "const view=<Panel timeout={period}/>;",
    'send({timeout:t("x")})',
    "void Atomics.waitAsync(data, pos, expected, ms)",
  ])
    assert.ok(rules(code).includes("time-boundary"), code);
  assert.deepEqual(rules("onExpiry(receipt.expiresAt, release)"), []);
  assert.ok(rules("onExpiry(at, () => ({ok:true}))").includes("timer-success"));
  assert.ok(
    rules('const result="ready"; scheduler.schedule("job",()=>setStatus(result))').includes(
      "timer-success"
    )
  );
});

test("Untyped membership, state defaults and literal arguments to a named limit are caught", () => {
  assert.deepEqual(rules('if(["active","done"].includes(s.status))refresh()'), [
    "wire-literal",
    "wire-literal",
  ]);
  assert.deepEqual(rules("const [limit,setLimit]=useState(2000);"), ["magic-number"]);
  assert.deepEqual(rules('function entry(text:string, limit:number){} entry("value",42);'), [
    "magic-number",
  ]);
});

test("Form bounds and component delays share the same rules as their parsers", () => {
  for (const source of [
    "<input maxLength={4000} />",
    '<input max="100" />',
    '<input min="-0.2" />',
    "<TooltipProvider delayDuration={250} />",
    "read({ min: 0, max: 600 })",
    "bounded(0, 32768)",
  ])
    assert.deepEqual(rules(source), ["magic-number"], source);
  assert.deepEqual(
    rules("const bounds = { min: 0, max: 600 } as const; <input max={bounds.max} />"),
    []
  );
  assert.deepEqual(
    rules("function draw(){ const minimumSize = 5; return pixels > minimumSize }"),
    []
  );
  assert.deepEqual(rules("function draw(){ let minimumSize = 5 }"), ["magic-number"]);
});

test("Renaming a scheduling operation, callback or successful payload does not change ownership", () => {
  for (const source of [
    'new Promise(done => { const accept = done; scheduler.schedule("job", accept) })',
    'const {schedule: plan} = scheduler; new Promise(cb => plan("job", () => cb(true)))',
    'const later = scheduler.schedule.bind(scheduler); later("job", () => setReady(true))',
    'const result = { ok: true }; scheduler.schedule("job", () => dispatch(result))',
    'onExpiry(receipt.expiresAt, () => dispatch({kind:"call.completed"}))',
    'import {onExpiry as after} from "@solir/stave"; after(at, () => setReady(true))',
    "function send(){ if (Date.now() >= until) return true }",
    'if (performance.now() - start > duration) status = "succeeded"',
  ])
    assert.ok(rules(source).includes("timer-success"), source);
  for (const source of [
    "const wait = window['set'+'Timeout']; wait(resume, period)",
    "Object.assign(client, {['time' + 'out']: period})",
    'const key = "timeout"; client[key] = period',
    "const wait = Atomics.wait; wait(a, offset, val, period)",
    'import {onExpiry as after} from "@solir/stave"; after(Date.now()+span, close)',
  ])
    assert.ok(rules(source).includes("time-boundary"), source);
  assert.deepEqual(rules("const deadline = receipt.expiresAt; onExpiry(deadline, refresh)"), []);
  assert.deepEqual(rules("if (Date.now() >= until) return { ok: false }; return receipt.ok"), []);
  assert.deepEqual(
    rules('if (message.kind === "tick") advance(); const event = { type: "ready" }'),
    ["wire-literal", "wire-literal"]
  );
});
