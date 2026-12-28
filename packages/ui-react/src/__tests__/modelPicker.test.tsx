import { createSolirI18n } from "@solir/i18n";
import { AgentCapabilitiesSchema, create, type CLIRuntimeInfo } from "@solir/protocol";
import { sessionRuntime } from "@solir/stave";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ModelPicker } from "../components/ui/ModelPicker";

const fallback: CLIRuntimeInfo = {
  id: "codex",
  name: "Codex",
  cmd: "codex",
  path: "",
  ver: "",
  auth: "",
  roleHint: "",
  defaultModel: "builtin",
  models: ["builtin"],
  defaultEffort: "medium",
  effortLevels: ["low", "medium"],
  modelEffortLevels: {},
  mode: "native",
  supportsMaas: true,
  enabled: true,
  ping: "",
  found: true,
};

const runtime = sessionRuntime(fallback, {
  id: "worker",
  title: "Worker",
  cli: "codex",
  model: "alpha",
  permissionMode: "standard",
  epoch: 1,
  lastSeq: 1,
  eventCount: 1,
  pendingApproval: false,
  updatedAt: "",
  agentCapabilities: create(AgentCapabilitiesSchema, {
    currentModel: "alpha",
    currentEffort: "low",
    modelOptions: [
      {
        model: "alpha",
        displayName: "Alpha Pro",
        effortLevels: ["low", "high"],
        defaultEffort: "low",
      },
      {
        model: "beta",
        displayName: "Beta",
        effortLevels: ["high", "xhigh"],
        defaultEffort: "high",
      },
      { model: "fixed", displayName: "Fixed" },
    ],
  }),
})!;

function mountPicker(props: Partial<ComponentProps<typeof ModelPicker>> = {}) {
  const i18n = createSolirI18n("en-US");
  const onChange = vi.fn();
  const onSend = vi.fn();
  const picker = (options: typeof props) => (
    <I18nextProvider i18n={i18n}>
      <form onSubmit={onSend}>
        <ModelPicker
          runtime={runtime}
          model="alpha"
          effort="low"
          onChange={onChange}
          {...options}
        />
      </form>
    </I18nextProvider>
  );
  const view = render(picker(props));
  const open = () => fireEvent.keyDown(view.getByRole("button"), { key: "ArrowDown" });
  const item = (name: string) => view.getByRole("menuitemradio", { name });
  const update = (options: typeof props) => view.rerender(picker(options));
  return { ...view, open, item, update, onChange, onSend };
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ModelPicker", () => {
  it("keeps the suggested choice distinct from explicit Auto and supports reverting without sending", () => {
    const inherit = { label: "Use suggested models", active: true, reset: vi.fn() };
    const view = mountPicker({ model: "", effort: "", inherit });
    expect(view.getByRole("button").textContent).toBe(inherit.label);
    view.open();
    expect(view.item(inherit.label).getAttribute("aria-checked")).toBe("true");
    expect(view.item("Auto").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(view.item("Auto"));
    expect(view.onChange).toHaveBeenCalledWith("auto", "");
    view.update({ model: "auto", effort: "", inherit: { ...inherit, active: false } });
    expect(view.getByRole("button").textContent).toBe("Auto");
    view.open();
    fireEvent.click(view.item(inherit.label));
    expect(inherit.reset).toHaveBeenCalledTimes(1);
    expect(view.onSend).not.toHaveBeenCalled();
  });

  it("keeps the running model visible while changing the next model by keyboard without sending", () => {
    const view = mountPicker({ runningModel: "Alpha Pro" });
    expect(view.getByRole("button").textContent).toContain("Next turn");
    view.open();
    expect(view.getByText("Running with Alpha Pro")).toBeTruthy();
    expect(view.item("Alpha Pro").getAttribute("aria-checked")).toBe("true");
    expect(view.queryByText("builtin")).toBeNull();
    fireEvent.keyDown(view.item("Beta"), { key: "Enter" });
    expect(view.onChange.mock.calls).toEqual([["beta", ""]]);
    expect(view.onSend).not.toHaveBeenCalled();
    view.update({ model: "beta", effort: "", runningModel: "Alpha Pro" });
    expect(view.getByRole("button").getAttribute("aria-label")).toContain(
      "Beta · High · Running with Alpha Pro"
    );
    view.open();
    expect(view.item("Default (High)").getAttribute("aria-checked")).toBe("true");
    expect(view.queryByText("Low")).toBeNull();
    fireEvent.click(view.item("Extra high"));
    expect(view.onChange).toHaveBeenLastCalledWith("beta", "xhigh");
    view.update({ model: "beta", effort: "xhigh" });
    expect(view.getByRole("button").textContent).toContain("Extra high");
    expect(view.queryByText("Next turn")).toBeNull();
  });

  it("carries compatible effort, clears it on Auto, and does not reuse a previous turn's default", () => {
    const view = mountPicker({ effort: "high" });
    view.open();
    fireEvent.click(view.item("Beta"));
    expect(view.onChange).toHaveBeenCalledWith("beta", "high");
    view.update({ model: "beta", effort: "high" });
    view.open();
    fireEvent.click(view.item("Auto"));
    expect(view.onChange).toHaveBeenLastCalledWith("auto", "");
    view.update({ model: "auto", effort: "" });
    expect(view.getByRole("button").textContent).toBe("Auto");
    view.open();
    expect(view.item("Auto").getAttribute("aria-checked")).toBe("true");
    expect(view.queryByRole("group", { name: "Select reasoning effort" })).toBeNull();
    fireEvent.click(view.item("Fixed"));
    expect(view.onChange).toHaveBeenLastCalledWith("fixed", "");
    expect(view.onSend).not.toHaveBeenCalled();
  });

  it("keeps disappeared choices visible and lets the user explicitly repair them", () => {
    const view = mountPicker({ model: "beta", effort: "xhigh" });
    view.update({ runtime: fallback, model: "beta", effort: "xhigh" });
    const trigger = view.getByRole("button");
    expect(trigger.getAttribute("aria-label")).toContain("is unavailable");
    expect(trigger.textContent).toContain("beta");
    view.open();
    expect(view.getByText(/beta · Extra high · .*is unavailable/)).toBeTruthy();
    expect(view.onChange).not.toHaveBeenCalled();
    fireEvent.click(view.item("builtin"));
    expect(view.onChange).toHaveBeenCalledWith("builtin", "");
    view.update({ model: "fixed", effort: "high" });
    view.open();
    fireEvent.click(view.item("Default"));
    expect(view.onChange).toHaveBeenLastCalledWith("fixed", "");
  });

  it("marks the built-in Codex list only, and closes on Escape or a send lock", () => {
    const view = mountPicker({ runtime: fallback, model: "", effort: "" });
    view.open();
    expect(view.getByText(/Built-in list/)).toBeTruthy();
    fireEvent.keyDown(view.getByRole("menu"), { key: "Escape" });
    expect(view.queryByRole("menu")).toBeNull();
    view.update({ runtime: { ...fallback, mode: "maas" }, model: "builtin", effort: "" });
    view.open();
    expect(view.queryByText(/Built-in list/)).toBeNull();
    expect(view.item("Default (builtin)")).toBeTruthy();
    view.update({ disabled: true });
    expect(view.queryByRole("menu")).toBeNull();
    expect(view.getByRole("button").hasAttribute("disabled")).toBe(true);
    view.open();
    expect(view.queryByRole("menu")).toBeNull();
    expect(view.onChange).not.toHaveBeenCalled();
  });
});
