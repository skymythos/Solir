import {
  AgentCapabilitiesSchema,
  CliRuntimeInfoSchema,
  SessionSchema,
  create,
} from "@solir/protocol";
import { describe, expect, it } from "vite-plus/test";
import { mapCliRuntime } from "./clef/catalogMappers";
import { mapSession } from "./clef/mappers";
import {
  defaultModelEffort,
  isModelSelectionAvailable,
  modelAvailable,
  resolveEffortForModel,
  resolveModelEffortLevels,
  runtimeModel,
  sessionRuntime,
} from "./types/runtimeModels";
import { resolveCliSelection } from "./state/cliSelection";

const cli = mapCliRuntime(
  create(CliRuntimeInfoSchema, {
    id: "codex",
    models: ["builtin"],
    defaultModel: "builtin",
    defaultEffort: "medium",
    effortLevels: ["low", "medium", "high"],
  })
);

const session = mapSession(
  create(SessionSchema, {
    id: "worker",
    toolId: "codex",
    model: "alpha",
    effort: "low",
    agentCapabilities: {
      currentModel: "alpha",
      currentEffort: "low",
      modelOptions: [
        {
          model: "alpha",
          displayName: "Alpha Pro",
          effortLevels: ["low", "high"],
          defaultEffort: "low",
        },
        { model: "beta", effortLevels: ["high", "xhigh"], defaultEffort: "high" },
        { model: "fixed" },
      ],
    },
  })
);

describe("project model selection", () => {
  it("requires an installed enabled local runtime once the tool list is available", () => {
    const active = { ...cli, enabled: true, found: true };
    const canSend = (clis: (typeof cli)[], target = session) =>
      modelAvailable({ clis, sessions: [target] }, target.id, cli.id, {
        model: "auto",
        effort: "",
      });
    expect(canSend([])).toBe(true);
    expect(canSend([active])).toBe(true);
    expect(canSend([{ ...active, enabled: false }])).toBe(false);
    expect(canSend([{ ...active, found: false }])).toBe(false);
    expect(canSend([{ ...active, id: "claude" }])).toBe(false);
    expect(canSend([cli], { ...session, sshHostId: "host" })).toBe(true);
    expect(canSend([cli], { ...session, executionEnv: "remote" })).toBe(true);
  });

  it("projects session choices and per-model defaults without mutating the tool catalog", () => {
    const runtime = sessionRuntime(cli, session, "beta")!;
    expect(runtime.models).toEqual(["alpha", "beta", "fixed"]);
    expect(runtime.capabilities?.modelOptions[0]?.displayName).toBe("Alpha Pro");
    expect(runtime.effortLevels).toEqual(["high", "xhigh"]);
    expect(defaultModelEffort(runtime, "alpha")).toBe("low");
    expect(defaultModelEffort(runtime, "beta")).toBe("high");
    expect(defaultModelEffort(runtime, "fixed")).toBe("");
    expect(resolveEffortForModel(runtime, "beta", "high")).toBe("high");
    expect(resolveEffortForModel(runtime, "beta", "low")).toBe("");
    expect(resolveModelEffortLevels(runtime, "fixed")).toEqual([]);
    expect(isModelSelectionAvailable(runtime, "fixed", "")).toBe(true);
    expect(isModelSelectionAvailable(runtime, "fixed", "high")).toBe(false);
    expect(cli.models).toEqual(["builtin"]);
    expect(cli.capabilities).toBeUndefined();
  });

  it("does not treat the previous Codex turn or built-in list as the provider default", () => {
    expect(resolveCliSelection([cli], "codex")).toMatchObject({
      selectedModel: "",
      selectedEffort: "",
    });
    for (const runtime of [cli, sessionRuntime(cli, session, "auto")!]) {
      expect(runtimeModel(runtime, "auto")).toBe("auto");
      expect(defaultModelEffort(runtime, "auto")).toBe("");
      expect(resolveModelEffortLevels(runtime, "auto")).toEqual([]);
      expect(isModelSelectionAvailable(runtime, "auto", "")).toBe(true);
      expect(isModelSelectionAvailable(runtime, "", "")).toBe(true);
    }
  });

  it.each([
    ["removed", "high"],
    ["beta", "low"],
  ])("preserves an invalidated pair %s/%s for reselection", (model, effort) => {
    const previous = { ...session, model, effort };
    expect(resolveCliSelection([cli], "codex", previous)).toMatchObject({
      selectedModel: model,
      selectedEffort: effort,
    });
    expect(isModelSelectionAvailable(sessionRuntime(cli, previous), model, effort)).toBe(false);
  });

  it("does not leak session capabilities across other tools, remote sessions or MaaS", () => {
    const routed = { ...cli, mode: "maas" };
    expect(sessionRuntime(routed, session)).toBe(routed);
    expect(
      resolveCliSelection([routed], "codex", { ...session, model: "", effort: "" })
    ).toMatchObject({ selectedModel: "builtin", selectedEffort: "medium" });
    expect(sessionRuntime(cli, { ...session, cli: "other" })).toBe(cli);
    expect(sessionRuntime(cli, { ...session, executionEnv: "remote" })).toBe(cli);
    expect(sessionRuntime(cli, { ...session, sshHostId: "remote" })).toBe(cli);
    expect(sessionRuntime(cli, { ...session, archived: true })).toBe(cli);
  });

  it("keeps the current ACP model's negotiated effort levels scoped to that model", () => {
    const tool = { ...cli, id: "acp", defaultEffort: "", effortLevels: [] };
    const active = {
      ...session,
      cli: tool.id,
      agentCapabilities: create(AgentCapabilitiesSchema, {
        models: ["alpha", "beta"],
        currentModel: "alpha",
        currentEffort: "low",
        effortLevels: ["low"],
      }),
    };
    const runtime = sessionRuntime(tool, active)!;
    expect(resolveModelEffortLevels(runtime, "alpha")).toEqual(["low"]);
    expect(resolveModelEffortLevels(runtime, "beta")).toEqual([]);
    expect(resolveEffortForModel(runtime, "beta", "low")).toBe("");
  });
});
