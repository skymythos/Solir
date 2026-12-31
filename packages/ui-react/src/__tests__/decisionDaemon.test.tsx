import { expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createObjectGraph } from "@solir/stave";
import { sessionHost } from "../../../stave/src/testSupport/sessionHost";
import { DecisionSettings } from "../components/settings/maas/DecisionSettings";
import { StaveProvider } from "../primitives/StaveContext";

const ctl = (id: string) => screen.getByTestId("decision-" + id);
const click = (id: string) => fireEvent.click(ctl(id));
const change = (id: string, value: string) => fireEvent.change(ctl(id), { target: { value } });
const binary = join(import.meta.dirname, "../../../../bin/solird");
const timeout = 30_000;
const key = "test-local-only-" + randomUUID();
const read = (home: string) => readFileSync(join(home, "meta", "gateway_state.json"), "utf8");
const wait = { timeout: 4500 };
const keys = new Map<string, string>();

async function drive(
  home: string,
  test: (f: ReturnType<typeof createObjectGraph>) => Promise<void>
) {
  const path = join(home, "test.sock");
  const bootSecret = randomUUID();
  const child = spawn(binary, ["--socket", path, "--handshake-stdin"], {
    env: {
      HOME: home,
      SOLIR_HOME: home,
      PATH: process.env.PATH,
      TMPDIR: home,
      LANG: "en_US.UTF-8",
    },
    stdio: "pipe",
  });
  const done = once(child, "exit");
  child.stderr.resume();
  const output = createInterface({ input: child.stdout });
  const send = (json: unknown) => child.stdin.write(JSON.stringify(json) + "\n");
  const sync = (set: Record<string, string>, remove: string[]) =>
    send({ op: "secrets.sync", set, delete: remove });
  const ready = once(output, "line", { signal: AbortSignal.timeout(5000) });
  send({ bootSecret, hostName: "TestHost", secrets: Object.fromEntries(keys) });
  try {
    expect(JSON.parse((await ready)[0]).ready).toBe(true);
    const socket = createConnection(path);
    await once(socket, "connect");
    socket.write(bootSecret + "\n");
    const host = sessionHost({
      async send(buf) {
        const raw = Buffer.from(new Uint8Array(buf));
        if (raw.includes(key)) throw new Error("secret in RPC");
        socket.write(raw);
      },
      onFrame(cb) {
        const push = (raw: Buffer) => {
          if (raw.includes(key)) throw new Error("secret in response");
          cb(new Uint8Array(raw).buffer);
        };
        socket.on("data", push);
        return () => socket.off("data", push);
      },
    });
    host.native.secureStorage.hasKey = async (id) => keys.has(id);
    host.native.secureStorage.setSecret = async (id, value) => {
      keys.set(id, value);
      sync({ [id]: value }, []);
    };
    host.native.secureStorage.deleteSecret = async (id) => {
      keys.delete(id);
      sync({}, [id]);
    };
    const graph = createObjectGraph(host);
    try {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      render(
        <StaveProvider graph={graph}>
          <DecisionSettings />
        </StaveProvider>
      );
      click("toggle");
      await test(graph);
      expect(read(home)).not.toContain(key);
      expect(JSON.stringify(graph.getState().maas)).not.toContain(key);
    } finally {
      cleanup();
      graph.dispose();
      socket.destroy();
    }
  } finally {
    output.close();
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
    try {
      expect((await done)[0]).toEqual(0);
    } finally {
      clearTimeout(timer);
    }
    expect(existsSync(path)).toBe(false);
  }
}

async function add(service: string) {
  click("add");
  change("service", service);
  change("key", key);
  click("connect");
  await waitFor(() => expect(screen.queryByTestId("decision-key")).toBeNull(), wait);
}

it.runIf(process.env.SOLIR_DECISION_E2E === "1")(
  "uses the actual React settings, Stave, UDS, solird handshake, stdin sync and restarts",
  async () => {
    const home = mkdtempSync("/tmp/decision-app-");
    try {
      await drive(home, async (graph) => {
        await add("typesafe");
        await add("google");
        await add("openai");
        const providers = graph.getState().maas.providers;
        expect(providers).toHaveLength(3);
        expect(providers.every((p) => p.hasApiKey && !p.apiKeyPreview)).toBe(true);
        const byService = (name: string) =>
          providers.find((p) => p.id.startsWith("decision-" + name + "-"))!.id;
        click("jev");
        change("mode-context", "shadow");
        change("provider-context", byService("google"));
        change("model-context", "gemini-decision-1");
        change("mode-model_selection", "active");
        change("provider-model_selection", byService("openai"));
        click("save");
        await waitFor(() => expect(graph.getState().maas.decisionRevision).toBe(1), wait);
        expect(graph.getState().maas.decisionPolicies?.[0]?.routes).toHaveLength(4);
        expect(graph.getState().maas.repairGrants).toEqual([]);
      });
      const jevKey = [...keys.keys()].find((s) => s.startsWith("maas:decision-typesafe-"));
      keys.delete(jevKey!);
      await drive(home, async (graph) => {
        expect(ctl("mode-routing")).toHaveProperty("value", "shadow");
        expect(ctl("mode-pr_review")).toHaveProperty("value", "shadow");
        expect(ctl("model-context")).toHaveProperty("value", "gemini-decision-1");
        expect(ctl("model-model_selection")).toHaveProperty("value", "gpt-6-luna");
        expect(screen.queryByTestId("decision-jev")).toBeNull();
        click("reconnect");
        change("key", key);
        click("connect");
        await screen.findByTestId("decision-jev", {}, wait);
        expect(graph.getState().maas.providers).toHaveLength(3);
        const row = screen.getByText(/^TypeSafe · /, { selector: "span" }).parentElement!;
        const remove = () => fireEvent.click(row.querySelector('[data-testid="decision-remove"]')!);
        remove();
        remove();
        await waitFor(() => expect(graph.getState().maas.decisionRevision).toBe(2), wait);
        expect(ctl("mode-routing")).toHaveProperty("value", "off");
        expect(ctl("mode-pr_review")).toHaveProperty("value", "off");
        expect(keys.has(jevKey!)).toBe(false);
      });
      await drive(home, async (graph) => {
        expect(graph.getState().maas.decisionRevision).toBe(2);
        expect(graph.getState().maas.providers).toHaveLength(2);
        expect(ctl("mode-routing")).toHaveProperty("value", "off");
        expect(ctl("mode-pr_review")).toHaveProperty("value", "off");
        expect(ctl("model-context")).toHaveProperty("value", "gemini-decision-1");
        expect(ctl("model-model_selection")).toHaveProperty("value", "gpt-6-luna");
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  timeout
);
