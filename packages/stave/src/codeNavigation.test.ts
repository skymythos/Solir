import { describe, expect, it } from "vite-plus/test";
import { ClefOp, create, CodeNavigationResponseSchema } from "@solir/protocol";
import { parseExternalAppIntent, selectedFile, navigationTrail } from "./index";
import { createNavigationController } from "./controllers/codeNavigation";
import { workbenchTest } from "./controllers/workbenchTest";

const request = { kind: "navigation.query", action: "definition", line: 1, character: 2 } as const;
const result = create(CodeNavigationResponseSchema, {
  status: "ready",
  language: "go",
  locations: [
    {
      path: "answer.go",
      revision: "v1",
      line: 0,
      character: 5,
      endLine: 0,
      endCharacter: 11,
      usage: "declaration",
      preview: "func answer() {}",
    },
  ],
});

function harness() {
  const env = workbenchTest("main.go");
  const pending: Array<(res: unknown) => void> = [];
  env.call.mockImplementation(async ({ op, reqInit }) => {
    if (op === ClefOp.PROJECT_READ_FILE)
      return {
        revision: "v1",
        relPath: reqInit.relPath,
        content: "func answer() {}",
        rawBytes: new Uint8Array(),
        totalSize: 5n,
      };
    if (reqInit.action === "cancel") return {};
    return new Promise((resolve) => pending.push(resolve));
  });
  const controller = createNavigationController(env.ctx);
  return { ...env, ...controller, pending, state: env.store.getState };
}

describe("Code navigation", () => {
  it("disallows external server registration and command dispatch", () => {
    for (const kind of [
      "navigation.settings",
      "navigation.query",
      "navigation.choose",
      "navigation.history",
      "navigation.dismiss",
    ])
      expect(() => parseExternalAppIntent({ kind, action: "register", path: "/bin/sh" })).toThrow();
  });
  it("does not send local server settings or drafts from a paired client", async () => {
    const { state, handlers, store, visit, call, dispose } = harness();
    store.setState({ capabilities: { ...state().capabilities, supportsLocalPty: false } });
    visit("draft.go", { draft: "private change" });
    await handlers["navigation.settings"]({ kind: "navigation.settings", action: "list" });
    await handlers["navigation.query"](request);
    expect(call).not.toHaveBeenCalled();
    dispose();
  });
  it("keeps single-result history and moves to the exact UTF-16 column", async () => {
    const { state, handlers, pending, dispose } = harness();
    const operation = handlers["navigation.query"](request);
    pending.shift()?.(result);
    await operation;
    expect(selectedFile(state()).reveal).toMatchObject({
      path: "answer.go",
      line: 0,
      character: 5,
    });
    expect(navigationTrail(state())?.back).toHaveLength(1);
    await handlers["navigation.history"]({
      kind: "navigation.history",
      direction: "back",
      line: 0,
      character: 5,
    });
    expect(selectedFile(state()).reveal).toMatchObject({ path: "main.go", line: 1, character: 2 });
    await handlers["navigation.history"]({
      kind: "navigation.history",
      direction: "forward",
      line: 1,
      character: 2,
    });
    expect(selectedFile(state()).path).toBe("answer.go");
    dispose();
  });
  it("only publishes the newest response and never jumps after dismissal or tab replacement", async () => {
    const { call, state, handlers, pending, visit, dispose } = harness();
    const a = handlers["navigation.query"](request);
    const b = handlers["navigation.query"]({ ...request, action: "references" });
    const first = pending.shift();
    pending.shift()?.(result);
    await b;
    first?.(result);
    await a;
    expect(state().codeNavigation.query?.action).toBe("references");
    expect(selectedFile(state()).path).toBe("main.go");
    const c = handlers["navigation.query"](request);
    handlers["navigation.dismiss"]({ kind: "navigation.dismiss" });
    pending.shift()?.(result);
    await c;
    expect(state().codeNavigation.query).toBeUndefined();
    expect(selectedFile(state()).path).toBe("main.go");
    const d = handlers["navigation.query"](request);
    visit("untouched.go");
    pending.shift()?.(result);
    await d;
    expect(state().codeNavigation.query).toBeUndefined();
    expect(selectedFile(state()).path).toBe("untouched.go");
    expect(call.mock.calls.filter(([spec]) => spec.reqInit.action === "cancel")).toHaveLength(3);
    dispose();
  });
  it("drops previews at dismissal and clears the previous language when switching files", async () => {
    const { handlers, visit, dispose, state, pending } = harness();
    const action = handlers["navigation.query"]({ ...request, action: "references" });
    pending.shift()?.(result);
    await action;
    handlers["navigation.dismiss"]({ kind: "navigation.dismiss" });
    expect(state().codeNavigation.response?.language).toBe("go");
    expect(state().codeNavigation.response).not.toHaveProperty("locations");
    visit("next.cpp");
    expect(state().codeNavigation.response).toBeUndefined();
    dispose();
  });
  it("omits draft contents from status checks and reports an unavailable connection", async () => {
    const { handlers, visit, dispose, state, call } = harness();
    visit("sample.go", { draft: "hello" });
    call.mockRejectedValueOnce(new Error("connection lost"));
    await handlers["navigation.query"]({ ...request, action: "status" });
    expect(call.mock.calls[0]?.[0].reqInit.draft).toBeUndefined();
    expect(state().codeNavigation.response?.status).toBe("failed");
    dispose();
  });
  it("cancels a draft request on edit, even if the disk revision did not change", async () => {
    const { state, handlers, store, pending, call, dispose } = harness();
    const file = selectedFile(state()),
      id = state().activeWorkspaceTabId;
    store.setState({ documents: new Map([[id, { ...file, draft: "first" }]]) });
    const op = handlers["navigation.query"](request);
    expect(call.mock.calls[0]?.[0].reqInit.draft).toBe("first");
    store.setState({ documents: new Map([[id, { ...file, draft: "second" }]]) });
    pending.shift()?.(result);
    await op;
    expect(selectedFile(state()).draft).toBe("second");
    expect(state().codeNavigation.query).toBeUndefined();
    dispose();
  });
});

const references = { ...request, action: "references" } as const;
const singleUse = create(CodeNavigationResponseSchema, {
  status: "ready",
  language: "go",
  locations: [result.locations[0]!, { ...result.locations[0]!, path: "caller.go", usage: "call" }],
});

describe("Reference lifecycle", () => {
  it("opens the sole usage, excluding declarations, only with complete results", async () => {
    const { state, pending, handlers, dispose } = harness();
    const partial = handlers["navigation.query"](references);
    pending.shift()?.({ ...singleUse, incomplete: true, detail: "document" });
    await partial;
    expect(selectedFile(state()).path).toBe("main.go");
    const full = handlers["navigation.query"](references);
    pending.shift()?.(singleUse);
    await full;
    expect(selectedFile(state()).reveal).toMatchObject({
      path: "caller.go",
      line: 0,
      character: 5,
    });
    expect(navigationTrail(state())?.back).toHaveLength(1);
    expect(navigationTrail(state())?.reference?.next.path).toBe("answer.go");
    dispose();
  });
  it("keeps the last preview through failed refreshes but clears it on pause", async () => {
    const { state, pending, handlers, dispose } = harness();
    const load = handlers["navigation.query"](references);
    pending.shift()?.({ ...result, incomplete: true });
    await load;
    for (const reply of [
      { ...result, status: "timeout" },
      { ...result, incomplete: true, locations: [] },
    ]) {
      const refresh = handlers["navigation.query"](references);
      expect(state().codeNavigation.query?.refresh).toBe("pending");
      pending.shift()?.(reply);
      await refresh;
      expect(state().codeNavigation.query).toMatchObject({
        refresh: "failed",
        reply: { locations: result.locations },
      });
    }
    const paused = handlers["navigation.query"](references);
    pending.shift()?.({ ...result, status: "paused" });
    await paused;
    expect(state().codeNavigation.query).toMatchObject({ error: "paused" });
    expect(state().codeNavigation.query).not.toHaveProperty("reply");
    dispose();
  });
  it("selecting the last preview cancels the refresh and wins over a later response", async () => {
    const { state, pending, handlers, dispose, call } = harness();
    const load = handlers["navigation.query"](references);
    pending.shift()?.({ ...result, incomplete: true });
    await load;
    const refresh = handlers["navigation.query"](references);
    const requestId = state().codeNavigation.query!.id;
    await handlers["navigation.choose"]({ kind: "navigation.choose", requestId, index: 0 });
    pending.shift()?.(singleUse);
    await refresh;
    expect(selectedFile(state()).path).toBe("answer.go");
    expect(
      call.mock.calls.some(
        ([s]) => s.reqInit.action === "cancel" && s.reqInit.requestId === requestId
      )
    ).toBe(true);
    dispose();
  });
  it("does not carry matches to another point or file", async () => {
    const { state, pending, handlers, visit, dispose } = harness();
    const load = handlers["navigation.query"](references);
    pending.shift()?.(result);
    await load;
    const next = handlers["navigation.query"]({ ...references, character: 9 });
    expect(state().codeNavigation.query?.reply).toBeUndefined();
    pending.shift()?.(result);
    await next;
    const refresh = handlers["navigation.query"]({ ...references, character: 9 });
    visit("changed.go");
    pending.shift()?.(singleUse);
    await refresh;
    expect(state().codeNavigation.query).toBeUndefined();
    expect(selectedFile(state()).path).toBe("changed.go");
    dispose();
  });
});
