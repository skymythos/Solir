import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  ClefOp,
  MaasStateSchema,
  MaasProviderSchema,
  SetMaasDecisionPolicyRequestSchema,
  UpsertMaasProviderRequestSchema,
  create,
  fromBinary,
  toBinary,
} from "@solir/protocol";
import { setup } from "../../../stave/src/testSupport/continuity";
import { DecisionSettings } from "../components/settings/maas/DecisionSettings";
import { StaveProvider } from "../primitives/StaveContext";

afterEach(cleanup);

const testKey = "local-fixture-only";
const policyOp = ClefOp.MAAS_SET_DECISION_POLICY;
const upsertOp = ClefOp.MAAS_UPSERT_PROVIDER;
const control = (id: string) => screen.getByTestId("decision-" + id);
const click = (id: string) => fireEvent.click(control(id));
const change = (id: string, value: string) => fireEvent.change(control(id), { target: { value } });

async function environment() {
  const snapshot = create(MaasStateSchema);
  const keys = new Set<string>();
  const reply = () => {
    for (const p of snapshot.providers) p.hasApiKey = keys.has("maas:" + p.id);
    return toBinary(MaasStateSchema, snapshot);
  };
  const f = await setup(
    {
      [upsertOp]: ({ payload }) => {
        const { id, baseUrl, name, connectorType, enabled } = fromBinary(
          UpsertMaasProviderRequestSchema,
          payload
        );
        snapshot.providers.push(
          create(MaasProviderSchema, { id, baseUrl, name, connectorType, enabled })
        );
        return reply();
      },
      [policyOp]: ({ payload }) => {
        const request = fromBinary(SetMaasDecisionPolicyRequestSchema, payload);
        if (request.policy && request.expectedRevision === snapshot.decisionRevision) {
          snapshot.decisionRevision++;
          snapshot.decisionPolicies = [request.policy];
        }
        return reply();
      },
    },
    true
  );
  onTestFinished(() => f.graph.dispose());
  const vault = f.host.native.secureStorage;
  vi.spyOn(vault, "hasKey").mockImplementation(async (key) => keys.has(key));
  vi.spyOn(vault, "setSecret").mockImplementation(async (key, value) => {
    if (value !== testKey) throw new Error("Unexpected fixture secret");
    keys.add(key);
  });
  render(
    <StaveProvider graph={f.graph}>
      <DecisionSettings />
    </StaveProvider>
  );
  click("toggle");
  return { ...f, vault, snapshot, keys };
}

async function addService(service: string) {
  click("add");
  change("service", service);
  change("key", testKey);
  click("connect");
  await waitFor(() => expect(screen.queryByTestId("decision-key")).toBeNull());
}

it("registers all three services and saves distinct project routes through Stave without putting a key on the wire", async () => {
  const f = await environment();
  await addService("typesafe");
  await addService("google");
  await addService("openai");
  const [jev, google, openai] = f.snapshot.providers.map((p) => p.id);
  expect(f.keys.size).toBe(3);
  expect(f.requests(ClefOp.MAAS_SYNC_PROVIDER)).toHaveLength(0);
  change("scope", "project");
  click("jev");
  change("mode-context", "active");
  change("provider-context", google!);
  change("model-context", "gemini-decision-1");
  change("mode-model_selection", "shadow");
  change("provider-model_selection", openai!);
  click("toggle");
  click("toggle");
  expect(control("model-context")).toHaveProperty("value", "gemini-decision-1");
  click("save");
  await waitFor(() => expect(screen.queryByTestId("decision-cancel")).toBeNull());
  expect(f.state().maas.decisionPolicies).toEqual([
    {
      projectId: "project",
      routes: [
        { scenario: "routing", mode: "shadow", providerId: jev, model: "jev-latest" },
        { scenario: "pr_review", mode: "shadow", providerId: jev, model: "jev-latest" },
        { scenario: "context", mode: "active", providerId: google, model: "gemini-decision-1" },
        { scenario: "model_selection", mode: "shadow", providerId: openai, model: "gpt-6-luna" },
      ],
    },
  ]);
  expect(f.requests(policyOp)).toHaveLength(1);
  expect(f.requests(upsertOp)).toHaveLength(3);
  for (const req of [...f.requests(policyOp), ...f.requests(upsertOp)]) {
    expect(new TextDecoder().decode(req.payload)).not.toContain(testKey);
  }
  expect(JSON.stringify(f.state())).not.toContain(testKey);
});

it("restores a missing vault entry without creating a new provider or rewriting either rule", async () => {
  const f = await environment();
  await addService("typesafe");
  click("jev");
  click("save");
  await waitFor(() => expect(f.state().maas.decisionRevision).toBe(1));
  f.keys.clear();
  click("refresh");
  await screen.findByTestId("decision-reconnect");
  expect(screen.queryByTestId("decision-jev")).toBeNull();
  click("reconnect");
  expect(control("service")).toHaveProperty("disabled", true);
  change("key", testKey);
  click("connect");
  await screen.findByTestId("decision-jev");
  expect(f.vault.setSecret).toHaveBeenCalledTimes(2);
  expect(f.keys).toEqual(new Set(["maas:" + f.snapshot.providers[0]!.id]));
  expect(f.requests(upsertOp)).toHaveLength(1);
  expect(f.state().maas.decisionRevision).toBe(1);
  expect(control("mode-routing")).toHaveProperty("value", "shadow");
  expect(control("mode-pr_review")).toHaveProperty("value", "shadow");
});

it("clears sensitive input on a service change or collapse and leaves a concurrently restored key alone", async () => {
  const f = await environment();
  click("add");
  change("key", testKey);
  change("service", "openai");
  expect(control("key")).toHaveProperty("value", "");
  change("key", testKey);
  click("toggle");
  expect(screen.queryByTestId("decision-key")).toBeNull();
  click("toggle");
  expect(screen.queryByTestId("decision-key")).toBeNull();
  click("add");
  expect(control("key")).toHaveProperty("value", "");
  change("key", testKey);
  click("connect");
  await screen.findByTestId("decision-jev");
  const existing = [...f.keys][0]!;
  f.keys.clear();
  click("refresh");
  await screen.findByTestId("decision-reconnect");
  click("reconnect");
  change("key", testKey);
  f.keys.add(existing);
  click("connect");
  await screen.findByRole("alert");
  expect(f.vault.setSecret).toHaveBeenCalledTimes(1);
  expect(f.requests(upsertOp)).toHaveLength(1);
});
