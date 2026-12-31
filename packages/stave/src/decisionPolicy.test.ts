import { expect, it, vi } from "vite-plus/test";
import {
  ClefOp,
  MaasStateSchema,
  create,
  toBinary,
  fromBinary,
  SetMaasDecisionPolicyRequestSchema,
} from "@solir/protocol";
import { parseExternalAppIntent } from "./index";
import { setup } from "./testSupport/continuity";

const operation = ClefOp.MAAS_SET_DECISION_POLICY;
const route = {
  scenario: "pr_review",
  mode: "active",
  providerId: "typesafe",
  model: "jev-latest",
};
const repair = {
  sessionId: "child",
  url: "https://github.com/solir/project/pull/1",
  headSha: "abc",
};
const policy = { projectId: "project", routes: [route] };
const write = { kind: "maas.setDecisionPolicy", expectedRevision: 0, repair, ...policy } as const;
const refresh = { kind: "maas.refreshDecisions" } as const;
function snapshot(decisionRevision: number) {
  return toBinary(
    MaasStateSchema,
    create(MaasStateSchema, {
      decisionRevision,
      decisionPolicies: [policy],
      repairGrants: [repair],
      decisionStats: [
        {
          ...route,
          projectId: "project",
          observations: 10,
          matches: 5,
          compared: 7,
          abstained: 1,
          failed: 2,
          lastStatus: "ok",
          lastLatencyMs: 300,
        },
      ],
    })
  );
}

it("accepts only local decisions, serializes exact head and revision, and refreshes read-only", async () => {
  const id = "decision-typesafe-internal";
  const key = "maas:" + id;
  for (const intent of [
    { kind: "secrets.set", key, value: "fixture" },
    { kind: "secrets.check", keys: [key] },
    { kind: "secrets.delete", key },
    {
      kind: "maas.connectDecisionProvider",
      service: "typesafe",
      providerId: id,
      reconnect: true,
      value: "fixture",
    },
    { kind: "maas.deleteProvider", providerId: id },
  ])
    expect(() => parseExternalAppIntent(intent)).toThrow();
  expect(() => parseExternalAppIntent(write)).toThrow();
  expect(() => parseExternalAppIntent(refresh)).toThrow();
  const { state, dispatch, requests, graph } = await setup({ [operation]: () => snapshot(1) });
  const clis = state().clis;
  await dispatch(write);
  const request = (index: number) =>
    fromBinary(SetMaasDecisionPolicyRequestSchema, requests(operation)[index]!.payload);
  expect(request(0)).toMatchObject({ expectedRevision: 0, policy, repair, readOnly: false });
  expect(state().maas).toMatchObject({
    decisionRevision: 1,
    decisionPolicies: [policy],
    repairGrants: [repair],
    decisionStats: [{ matches: 5, failed: 2, compared: 7, abstained: 1 }],
  });
  await dispatch(refresh);
  expect(request(1)).toMatchObject({ readOnly: true });
  expect(request(1).policy).toBeUndefined();
  expect(request(1).repair).toBeUndefined();
  await dispatch({ ...write, repair: undefined, expectedRevision: 1, routes: [] });
  expect(request(2)).toMatchObject({
    expectedRevision: 1,
    policy: { projectId: "project", routes: [] },
  });
  expect(request(2).repair).toBeUndefined();
  expect(state().clis).toBe(clis);
  graph.dispose();
});

it("keeps a newer decision snapshot when a delayed refresh returns and blocks overlapping edits", async () => {
  const { state, requests, dispatch, paused, reply, graph } = await setup({
    [operation]: () => snapshot(2),
  });
  await dispatch(refresh);
  const saved = state().maas;
  paused.add(operation);
  const pending = dispatch(refresh);
  await dispatch({ ...write, expectedRevision: 2 });
  expect(requests(operation)).toHaveLength(2);
  reply(requests(operation)[1]!.reqId, snapshot(1));
  await pending;
  expect(state().maas).toBe(saved);
  expect(state().maasBusyAction).toBeNull();
  graph.dispose();
});

const connect = {
  kind: "maas.connectDecisionProvider",
  providerId: "decision-typesafe-local",
  service: "typesafe",
  value: "stub-key",
  reconnect: false,
} as const;

it("keeps native failures out of provider registration and releases its busy state", async () => {
  const f = await setup();
  const vault = f.host.native.secureStorage;
  vi.spyOn(vault, "setSecret").mockRejectedValue(new Error("unavailable"));
  await f.dispatch({ ...connect, service: "openai" });
  await f.dispatch({ ...connect, value: "line\nbreak" });
  await f.dispatch({ ...connect, reconnect: true });
  expect(vault.setSecret).not.toHaveBeenCalled();
  await f.dispatch(connect);
  expect(vault.setSecret).toHaveBeenCalledOnce();
  expect(f.requests(ClefOp.MAAS_UPSERT_PROVIDER)).toHaveLength(0);
  expect(f.state().maasBusyAction).toBeNull();
  expect(JSON.stringify(f.state())).not.toContain(connect.value);
  f.graph.dispose();
});

it("cleans up only an unregistered key and never calls model discovery", async () => {
  const f = await setup();
  const vault = f.host.native.secureStorage;
  const save = vi.spyOn(vault, "setSecret");
  const remove = vi.spyOn(vault, "deleteSecret");
  await f.dispatch(connect);
  const key = "maas:" + connect.providerId;
  expect(save).toHaveBeenCalledWith(key, connect.value);
  expect(f.requests(ClefOp.MAAS_UPSERT_PROVIDER)).toHaveLength(1);
  expect(f.requests(operation)).toHaveLength(1);
  expect(f.requests(ClefOp.MAAS_SYNC_PROVIDER)).toHaveLength(0);
  expect(remove).toHaveBeenCalledWith(key);
  expect(f.state().configuredSecrets[key]).toBe(false);
  f.graph.dispose();
});
