import { once } from "node:events";
import { access, constants, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { bounded, scratch, startTestProcess, verificationScope } from "./verification-scope.mjs";

const questions = process.argv[2] === "--questions";
const agents = ["qwen", "grok"];
if (!questions) agents.push("dsh");
const host = "127.0.0.1";
const exchange = expectedExchange();

async function listen(scope, server) {
  server.listen(0, host);
  scope.defer(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  await once(server, "listening");
  return server.address().port;
}

async function nextPort() {
  return verificationScope((scope) => listen(scope, createServer()), 2000);
}

function askColors(agent) {
  const options = ["Blue", "Green", "Gold"].map((label) => ({
    label,
    description: "Keep " + label,
  }));
  const q = { question: "Which colors should we keep?", options };
  if (agent === "qwen") Object.assign(q, { header: "Colors", multiSelect: true });
  if (agent === "grok") q.multi_select = true;
  const fn = { name: "ask_user_question", arguments: JSON.stringify({ questions: [q] }) };
  return {
    role: "assistant",
    tool_calls: [{ index: 0, id: "call_colors", type: "function", function: fn }],
  };
}

function echo(response, marker, agent) {
  const meta = { id: "solir-probe", model: "echo", created: Math.floor(Date.now() / 1000) };
  const usage = { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 };
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta, finish_reason) => {
    const chunk = {
      ...meta,
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason }],
    };
    if (finish_reason) chunk.usage = usage;
    response.write("data: " + JSON.stringify(chunk) + "\n\n");
  };
  if (marker === "QUESTION") {
    send(askColors(agent), null);
    send({}, "tool_calls");
  } else {
    send({ role: "assistant", content: "SOLIR" }, null);
    send({ content: "_OK_" + marker }, null);
    send({}, "stop");
  }
  response.end("data: [DONE]\n\n");
}

async function readPrompt(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 2_000_000) throw new Error("oversized prompt");
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks));
  const history = body.messages.flatMap(({ role, content }) => {
    if (role === "tool") {
      const colors = JSON.stringify(content ?? "").match(/\b(?:Blue|Green|Gold)\b/g) ?? [];
      return ["tool/" + colors.join("+")];
    }
    const pattern = /SOLIR_(REQUEST|OK)_(ALPHA|BETA|ASK)/g;
    return [...JSON.stringify(content ?? "").matchAll(pattern)].map(
      (m) => role + "/" + m[1] + "/" + m[2]
    );
  });
  return { history, bytes, stream: body.stream === true, model: body.model };
}

function expectedExchange() {
  if (questions) {
    return [
      { history: ["user/REQUEST/ASK"], reply: "QUESTION" },
      { history: ["user/REQUEST/ASK", "tool/Blue+Gold"], reply: "ASK" },
    ];
  }
  return [
    { history: ["user/REQUEST/ALPHA"], reply: "ALPHA" },
    { history: ["user/REQUEST/ALPHA", "assistant/OK/ALPHA", "user/REQUEST/BETA"], reply: "BETA" },
  ];
}

async function onModelRequest(request, response, probe) {
  if (request.url === "/v1/models" && request.method === "GET") {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        object: "list",
        data: [{ id: "echo", object: "model", owned_by: "solircheck" }],
      })
    );
    return;
  }
  if (request.url !== "/v1/chat/completions" || request.method !== "POST") {
    response.writeHead(404).end();
    return;
  }
  const { history, bytes, stream, model } = await readPrompt(request);
  const { calls, agent } = probe;
  const expected = exchange[calls.length];
  const valid = model === "echo" && stream && isDeepStrictEqual(history, expected?.history);
  calls.push({ valid, stream, history, bytes });
  if (!valid) {
    response.writeHead(400).end();
    return;
  }
  echo(response, expected.reply, agent);
}

async function catalogReady(url, signal) {
  for (let i = 0; i < 60; i++) {
    await delay(100, undefined, { signal });
    const response = await fetch(url, {
      headers: { authorization: "Bearer magpie" },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
    }).catch(() => null);
    if (!response) continue;
    const catalog = await response.json();
    if (catalog.data?.length === 0) continue;
    if (catalog.data?.some((m) => m.id === "solircheck/echo")) return;
    throw new Error("Isolated Magpie catalog mismatch");
  }
  throw new Error("Magpie did not start");
}

async function startGateway(scope, home, probe) {
  const server = createServer((req, res) => {
    onModelRequest(req, res, probe).catch(() => res.writeHead(400).end());
  });
  const upstream = await listen(scope, server);
  const port = await nextPort();
  const url = "http://" + host + ":" + upstream + "/v1";
  const address = host + ":" + port;
  const env = {
    HOME: home,
    TMPDIR: home,
    PATH: process.env.PATH,
    MAGPIE_ADDR: address,
    MAGPIE_NO_ACCOUNTS: "1",
    MAGPIE_NO_KEYCHAIN: "1",
  };
  const options = { env, cwd: home, stdio: "ignore" };
  const setup = startTestProcess(
    scope,
    "magpie",
    ["provider", "add", "solircheck", "url=" + url, "key=local-fixture", "models=echo"],
    options
  );
  await setup.wait();
  await setup.stop();
  const gateway = startTestProcess(scope, "magpie", ["serve"], options);
  await Promise.race([
    catalogReady("http://" + address + "/v1/models", scope.signal),
    gateway.wait().then(() => {
      throw new Error("Gateway exited during startup");
    }),
  ]);
  return String(port);
}

async function binary(agent) {
  const key = "SOLIR_" + agent.toUpperCase() + "_BIN";
  let candidates = [process.env[key]];
  if (!process.env[key]) {
    candidates = (process.env.PATH ?? "")
      .split(":")
      .filter(Boolean)
      .map((dir) => join(dir, agent));
  }
  for (const bin of candidates) {
    const executable = await access(bin, constants.X_OK).then(
      () => true,
      () => false
    );
    if (executable) return { [key]: resolve(bin) };
  }
  throw new Error("Missing " + agent + " executable, set " + key);
}

async function checkAgent(scope, agent, { home, port, probe }) {
  probe.agent = agent;
  const { calls } = probe;
  const working = join(home, agent);
  await mkdir(working, { mode: 0o700 });
  const env = {
    PATH: process.env.PATH,
    HOME: working,
    TMPDIR: working,
    LANG: "en_US.UTF-8",
    SOLIR_TEST_NODE: process.execPath,
    SOLIR_TEST_MAGPIE_AGENT: agent,
    SOLIR_TEST_MAGPIE_PORT: port,
    ...(await binary(agent)),
  };
  if (questions) env.SOLIR_TEST_MAGPIE_QUESTIONS = "1";
  calls.length = 0;
  const worker = startTestProcess(
    scope,
    join(home, "clef.test"),
    ["-test.run=^TestMagpieACP$", "-test.timeout=70s", "-test.v"],
    { env, cwd: working }
  );
  try {
    await bounded(worker.wait, 75000, agent);
  } finally {
    await worker.stop();
    console.log(agent, calls);
  }
  if (calls.length !== exchange.length || calls.some((c) => !c.valid)) {
    throw new Error("Expected two streamed requests with the matching conversation history");
  }
}

async function verify(scope) {
  const selected = process.argv.slice(2);
  if (questions) selected.shift();
  if (!selected.length) selected.push(...agents);
  if (selected.some((id) => !agents.includes(id)))
    throw new Error("Expected a client from " + agents.join(", "));
  const home = await scratch(scope);
  const build = startTestProcess(
    scope,
    "go",
    ["test", "-p", "2", "-c", "-o", join(home, "clef.test"), "./internal/clef"],
    { env: { ...process.env, GOMAXPROCS: "2" } }
  );
  await build.wait();
  await build.stop();
  const probe = { calls: [] };
  const port = await startGateway(scope, home, probe);
  const failures = [];
  for (const agent of new Set(selected)) {
    scope.signal.throwIfAborted();
    try {
      await checkAgent(scope, agent, { home, port, probe });
    } catch (err) {
      failures.push(err);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Magpie ACP verification failed");
}

await verificationScope(verify, 300000);
