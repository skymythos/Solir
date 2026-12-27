import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeFindings } from "./quality-native.mjs";

async function rules(path, source) {
  const findings = await nativeFindings([path], () => source);
  const parse = findings.filter((x) => x.rule === "parse");
  assert.deepEqual(parse, []);
  return findings.map((f) => f.rule);
}

test("Swift declarations, guards, optional chains and strings stay distinct from flow", async () => {
  const source = `#if canImport(Foundation)
private let resultLimit = 42
func read() {
 guard let size = input?.count, size <= resultLimit else { return }
 let value = #"if ready ? a : b"#
 if #available(macOS 12.0, *) { receive(value) }
}
#endif`;
  assert.deepEqual(await rules("view.swift", source), []);
  const invalid = `func read() {
 let name = ready ? "yes" : "no"
 if items.count <= 42 || busy { return } else { report() }
 record.status = "running"
 _ = sem.wait(timeout: .now() + limit)
}`;
  assert.deepEqual((await rules("view.swift", invalid)).sort(), [
    "guard-clause-else",
    "magic-number",
    "ternary",
    "time-boundary",
    "timer-success",
    "wire-literal",
  ]);
});

test("Swift permits a named receipt owner and rejects unregistered wait sites", async () => {
  const path = "apps/desktop/native/solir-speech/Receipt.swift";
  const src = "func wait() { let result = signal.wait(timeout: deadline) }";
  assert.deepEqual(await rules(path, src), []);
  assert.deepEqual(await rules(path, src.replace("func wait", "func collect")), ["time-boundary"]);
  assert.deepEqual(await rules("view.swift", "func go() { Task.sleep(for: delay) }"), [
    "time-boundary",
  ]);
});

test("Rust checks aliases, timeout defaults, macros and type-safe matches", async () => {
  const invalid = `use std::thread::sleep as nap;
fn done() {
 let i = rx.recv_timeout(budget).unwrap_or(true);
 let status = "running";
 if a { return; } else { fallback(); }
 assert!(rx.recv_timeout(budget));
 if len > 50 { fail(); }
}`;
  assert.deepEqual((await rules("business.rs", invalid)).sort(), [
    "guard-clause-else",
    "magic-number",
    "time-boundary",
    "time-boundary",
    "time-boundary",
    "timer-success",
    "wire-literal",
  ]);
  const valid = `const MAX: usize=200;
fn ok(){ if len > MAX { return; } submit(&raw); }
#[cfg(test)]
mod checks {fn check() { clock.sleep(period); }}`;
  assert.deepEqual(await rules("valid.rs", valid), []);
});

test("Kotlin rejects deadline and branching regressions, and permits Elvis", async () => {
  const src = `fun load() {
 val display = value ?: "none"
 withTimeout(budget) { fetch() }
 if (n > 12) { return } else { log() }
 if (x) {} else if (y) {} else if (z) {} else if (a) {}
 record.state = "active"
}`;
  assert.deepEqual((await rules("view.kt", src)).sort(), [
    "branch-chain",
    "guard-clause-else",
    "magic-number",
    "time-boundary",
    "wire-literal",
  ]);
});

test("Native syntax errors fail the policy pass", async () => {
  const findings = await nativeFindings(["broken.swift"], () => "func {{{");
  assert.ok(findings.some((f) => f.rule === "parse"));
});

test("Timer aliases, timed waits and ignored receipts cannot hide at native boundaries", async () => {
  const invalid = [
    ["kt", "import kotlinx.coroutines.delay as rest\nfun run(){rest(period)}"],
    ["kt", "fun f(){locker.await(period,TimeUnit.SECONDS)}"],
    ["kt", "fun f(){client.readTimeout(10, TimeUnit.SECONDS)}"],
    ["kt", "fun f(){kotlin.concurrent.timer(period = 100L) { done() }}"],
    ["rs", "fn run(){ let pause=std::thread::sleep; pause(period); }"],
    ["rs", "fn run(){ tokio::time::interval(period); }"],
    ["swift", "func run(){ let pause = Task.sleep; pause(nanoseconds: period) }"],
    ["swift", "func run(){ Timer(timeInterval: period, repeats: true, block: tick) }"],
  ];
  for (const [ext, body] of invalid)
    assert.ok((await rules("service." + ext, body)).includes("time-boundary"), body);
  assert.ok(
    (await rules("call.swift", "func run(){ let _ = signal.wait(timeout: due) }")).includes(
      "timer-success"
    )
  );
  assert.ok(
    (await rules("call.rs", "fn run(){let _ = chan.recv_timeout(period);}")).includes(
      "timer-success"
    )
  );
});

test("Unbraced Kotlin early returns and negative or compound thresholds are checked", async () => {
  assert.deepEqual(await rules("check.kt", "fun check(){ if (active) return else run() }"), [
    "guard-clause-else",
  ]);
  for (const [file, body] of [
    ["work.kt", "fun read(){if(n < -55) return}"],
    ["work.rs", "fn read(){if size>5 * 1024 * 1024 {return;}}"],
    ["work.swift", "func read(){if n < -33 { return }}"],
  ])
    assert.deepEqual(await rules(file, body), ["magic-number"]);
});

test("Duration fields and actual interval factories have distinct syntax", async () => {
  assert.deepEqual(
    await rules("clock.swift", "func read(){ let value = .now() + limit.interval }"),
    []
  );
  assert.ok(
    (await rules("work.rs", "fn f(){ let pulse=tokio::time::interval; pulse(period); }")).includes(
      "time-boundary"
    )
  );
});

test("Elapsed time does not prove native receipt or device readiness", async () => {
  for (const [path, source] of [
    ["sync.kt", "fun go(){ if (System.currentTimeMillis() >= until) return true }"],
    ["sync.swift", "func go(){ if Date() >= deadline { return true } }"],
    ["sync.rs", "fn go(){ if Instant::now() >= until { return Ok(()); } }"],
    ["sync.rs", "fn go(){ if let Err(_) = rx.recv_timeout(limit){ return Ok(true); } }"],
  ])
    assert.ok((await rules(path, source)).includes("timer-success"), source);
  for (const [path, source] of [
    ["sync.kt", "fun go(){ latch.await(wait, SECONDS) }"],
    ["sync.kt", "fun go(){ worker.join(limit) }"],
    ["sync.kt", "fun go(){ request.completeOnTimeout(true, wait, unit) }"],
    ["sync.swift", "func go(){ RunLoop.current.run(until: deadline) }"],
  ])
    assert.ok((await rules(path, source)).includes("time-boundary"), source);
  assert.deepEqual(
    await rules("sync.rs", "fn go(){ if Instant::now() >= until { return Err(late); } }"),
    []
  );
  assert.deepEqual(await rules("sync.kt", "fun go(){ worker.join(); result.await() }"), []);
});
