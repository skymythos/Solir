import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CoordinationSettings } from "../components/settings/CoordinationSettings";
import { SettingsSidebarNav } from "../components/settings/SettingsSidebarNav";

const values = { suggestions: 4, starts: 2, concurrency: 6, waves: 5, repairs: 2 };
const ceiling = { suggestions: 8, starts: 8, concurrency: 12, waves: 10, repairs: 4 };

function execution(inheritedManual?: boolean, manual?: boolean) {
  return { inheritedManual, manual };
}

function initial() {
  const shared = {
    inherited: values,
    ceiling,
    wavesUsed: 3,
    repairsUsed: 1,
    active: 5,
    ...execution(false),
  };
  return {
    projectMemoryByProjectId: {},
    activeProjectId: "project",
    connected: true,
    projects: [{ id: "project", name: "Toolkit", executionEnv: "local" }],
    sessions: [{ id: "thread", title: "Regression", projectId: "project" }],
    coordinationSettings: {
      ...shared,
      projectId: "project",
      revision: "p1",
      overrides: { concurrency: 7 },
      effective: { ...values, concurrency: 7 },
      inspections: [{ id: "held", sessionId: "main", threadIds: ["thread"], stopRequired: true }],
    },
    coordinationDefaults: {
      ...shared,
      projectId: "",
      revision: "g1",
      overrides: {},
      effective: values,
      inspections: [],
    },
    coordinationRequest: {
      projectId: "project",
      status: "ready",
      action: "refresh",
      conflict: false,
    },
    coordinationDefaultsRequest: { projectId: "", status: "ready", action: "refresh" },
  };
}
let state = initial();
const send = vi.fn();
vi.mock("../primitives/StaveContext", () => ({
  useSlice: (selector: (s: ReturnType<typeof initial>) => unknown) => selector(state),
  useDispatch: () => send,
}));
vi.mock("../i18n", () => ({
  useI18n: () => ({
    t: (key: string, vars?: Record<string, string | number>) =>
      [key, ...Object.values(vars ?? {})].join(" "),
  }),
}));
beforeEach(() => {
  state = initial();
  send.mockReset();
});
afterEach(cleanup);
function field(name: string) {
  return screen.getByLabelText("coordination." + name);
}
function enter(name: string, value: string) {
  fireEvent.change(field(name), { target: { value } });
}
function click(label: string) {
  fireEvent.click(screen.getByText("coordination." + label));
}
function button(label: string) {
  return screen.getByRole("button", { name: "coordination." + label });
}

function renderLimits() {
  const view = render(<CoordinationSettings />);
  click("advanced");
  return view;
}

function saveDisabled() {
  return screen.getByRole("button", { name: "coordination.save" }).hasAttribute("disabled");
}

describe("Project execution", () => {
  it("keeps execution choices and numeric controls behind advanced settings", () => {
    state.coordinationSettings.inspections = [];
    render(<CoordinationSettings />);
    expect(screen.getByText("coordination.scope Toolkit")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText("coordination.manual")).toBeNull();
    expect(button("advanced").getAttribute("aria-expanded")).toBe("false");
    click("advanced");
    expect(button("automatic").getAttribute("aria-pressed")).toBe("true");
    expect(button("manual").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("coordination.autoHint").id).toBe(
      button("automatic").getAttribute("aria-describedby")
    );
    expect(screen.getByText("coordination.manualHint").id).toBe(
      button("manual").getAttribute("aria-describedby")
    );
    click("advanced");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("coordination.refresh")).toBeNull();
    expect(screen.queryByText("coordination.global")).toBeNull();
    expect(screen.queryByText("coordination.save")).toBeNull();
  });

  it("sends only a mode with the observed revision and waits for the receipt", () => {
    const view = renderLimits();
    send.mockReset();
    click("automatic");
    expect(send).not.toHaveBeenCalled();
    const choice = button("manual");
    choice.focus();
    click("manual");
    expect(send).toHaveBeenCalledExactlyOnceWith({
      kind: "project.coordinationMode",
      projectId: "project",
      expectedRevision: "p1",
      mode: "manual",
    });
    state.coordinationRequest.action = "mode";
    state.coordinationRequest.status = "pending";
    view.rerender(<CoordinationSettings />);
    expect(button("automatic").getAttribute("aria-pressed")).toBe("true");
    expect(button("manual").getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(choice);
    click("manual");
    expect(send).toHaveBeenCalledTimes(1);
    state.coordinationRequest.status = "ready";
    state.coordinationSettings.revision = "p2";
    state.coordinationSettings.manual = true;
    view.rerender(<CoordinationSettings />);
    expect(button("manual").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("coordination.modeSaved")).toBeTruthy();
    expect(document.activeElement).toBe(button("manual"));
    expect(button("manual").getAttribute("aria-disabled")).toBe("false");
    expect(button("advanced").getAttribute("aria-expanded")).toBe("true");
    click("automatic");
    expect(send).toHaveBeenLastCalledWith({
      kind: "project.coordinationMode",
      projectId: "project",
      expectedRevision: "p2",
      mode: "automatic",
    });
  });

  it("respects an explicit automatic override and removes it only on an advanced reset", () => {
    Object.assign(state.coordinationSettings, execution(true, false));
    const view = renderLimits();
    expect(button("automatic").getAttribute("aria-pressed")).toBe("true");
    send.mockReset();
    click("followDefault");
    expect(send).toHaveBeenCalledExactlyOnceWith({
      kind: "project.coordinationMode",
      projectId: "project",
      expectedRevision: "p1",
      mode: "inherit",
    });
    state.coordinationSettings.manual = undefined;
    state.coordinationSettings.revision = "p2";
    view.rerender(<CoordinationSettings />);
    expect(button("manual").getAttribute("aria-pressed")).toBe("true");
    expect(button("advanced").getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByText("coordination.followDefault")).toBeNull();
  });

  it("keeps held work visible and never sends a request when toggling disclosure", () => {
    render(<CoordinationSettings />);
    expect(screen.getByText("Regression")).toBeTruthy();
    send.mockReset();
    click("advanced");
    expect(screen.getAllByRole("textbox")).toHaveLength(5);
    click("advanced");
    expect(screen.getByText("Regression")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the selected global scope explicit when collapsing and changing mode", () => {
    renderLimits();
    click("global");
    send.mockReset();
    click("advanced");
    expect(screen.getByText("coordination.scope coordination.global")).toBeTruthy();
    expect(screen.getByText("Regression")).toBeTruthy();
    click("advanced");
    click("manual");
    expect(send).toHaveBeenCalledExactlyOnceWith({
      kind: "project.coordinationMode",
      projectId: "",
      expectedRevision: "g1",
      mode: "manual",
    });
  });

  it("requires a draft to be saved or discarded before changing mode, scope or visibility", () => {
    renderLimits();
    send.mockReset();
    enter("repairs", "0");
    for (const label of ["manual", "advanced", "global"]) {
      expect(button(label).hasAttribute("disabled")).toBe(true);
      click(label);
    }
    expect(screen.getByDisplayValue("0")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    click("discard");
    expect(button("manual").hasAttribute("disabled")).toBe(false);
    click("advanced");
    expect(button("advanced").getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps numeric settings usable when the daemon cannot report execution mode", () => {
    state.coordinationSettings.inheritedManual = undefined;
    renderLimits();
    send.mockReset();
    expect(screen.getByText("coordination.modeUnavailable")).toBeTruthy();
    expect(button("automatic").hasAttribute("disabled")).toBe(true);
    expect(button("manual").hasAttribute("disabled")).toBe(true);
    click("manual");
    enter("waves", "6");
    click("save");
    expect(send).toHaveBeenCalledExactlyOnceWith({
      kind: "project.coordinationSave",
      projectId: "project",
      expectedRevision: "p1",
      overrides: { concurrency: 7, waves: 6 },
    });
  });

  it("offers a fresh read and blocks both mode choices on a stale write", () => {
    state.coordinationRequest = {
      projectId: "project",
      action: "mode",
      status: "failed",
      conflict: true,
    };
    renderLimits();
    send.mockReset();
    expect(screen.getByRole("alert").textContent).toBe("coordination.conflict");
    click("automatic");
    click("manual");
    click("refresh");
    expect(send).toHaveBeenCalledExactlyOnceWith({
      kind: "project.coordinationRefresh",
      projectId: "project",
    });
  });
});

describe("Project limits", () => {
  it("keeps the project section off paired devices in navigation and search", () => {
    const props = {
      section: "appearance",
      archivedCount: 0,
      onSearchChange: vi.fn(),
      onSelectSection: vi.fn(),
    } as const;
    const view = render(<SettingsSidebarNav {...props} desktop={false} searchQuery="" />);
    expect(screen.queryByText("coordination.title")).toBeNull();
    view.rerender(<SettingsSidebarNav {...props} desktop={false} searchQuery="concurrency" />);
    expect(screen.queryByText("coordination.limits")).toBeNull();
    view.rerender(<SettingsSidebarNav {...props} desktop searchQuery="concurrency" />);
    expect(screen.getByText("coordination.limits")).toBeTruthy();
  });

  it("previews occupied slots, edits the active scope and sends only overrides with revision", () => {
    renderLimits();
    expect(send).toHaveBeenCalledWith({
      kind: "project.coordinationRefresh",
      projectId: "project",
    });
    expect(screen.getByText("coordination.capacity 2 2")).toBeTruthy();
    enter("concurrency", "3");
    enter("repairs", "0");
    expect(screen.getByText("coordination.capacity 0 0")).toBeTruthy();
    expect(screen.getByText("coordination.preview coordination.project 0")).toBeTruthy();
    click("save");
    expect(send).toHaveBeenLastCalledWith({
      kind: "project.coordinationSave",
      projectId: "project",
      expectedRevision: "p1",
      overrides: { concurrency: 3, repairs: 0 },
    });
  });

  it("previews restoring a field, validates integer bounds and cancels without sending", () => {
    renderLimits();
    send.mockReset();
    fireEvent.click(screen.getByLabelText("coordination.resetField coordination.concurrency"));
    expect(screen.getByText("coordination.preview coordination.global 6")).toBeTruthy();
    enter("starts", "0");
    expect(saveDisabled()).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("coordination.range 1 8");
    enter("starts", "1.5");
    expect(saveDisabled()).toBe(true);
    enter("starts", "9");
    expect(saveDisabled()).toBe(true);
    click("discard");
    expect(screen.getByDisplayValue("7")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it("separates global and local saves and drops old choices on revision replacement", () => {
    const view = renderLimits();
    click("global");
    expect(send).toHaveBeenLastCalledWith({ kind: "project.coordinationRefresh", projectId: "" });
    enter("waves", "8");
    click("save");
    expect(send).toHaveBeenLastCalledWith({
      kind: "project.coordinationSave",
      projectId: "",
      expectedRevision: "g1",
      overrides: { waves: 8 },
    });
    state.coordinationDefaults.revision = "g2";
    state.coordinationDefaultsRequest.action = "save";
    view.rerender(<CoordinationSettings />);
    expect(screen.getByText("coordination.saved")).toBeTruthy();
    expect(saveDisabled()).toBe(true);
  });

  it("unlocks scope changes after resetting a new override without saving", () => {
    renderLimits();
    enter("repairs", "0");
    fireEvent.click(screen.getByLabelText("coordination.resetField coordination.repairs"));
    expect(saveDisabled()).toBe(true);
    click("global");
    expect(send).toHaveBeenLastCalledWith({ kind: "project.coordinationRefresh", projectId: "" });
  });

  it("preserves local edits after a conflict and requires fresh data before another write", () => {
    const view = renderLimits();
    enter("waves", "8");
    state.coordinationRequest = {
      projectId: "project",
      status: "failed",
      action: "save",
      conflict: true,
    };
    view.rerender(<CoordinationSettings />);
    expect(screen.getByRole("alert").textContent).toBe("coordination.conflict");
    expect(screen.getByDisplayValue("8")).toBeTruthy();
    expect(saveDisabled()).toBe(true);
    send.mockReset();
    click("reload");
    expect(send).toHaveBeenCalledExactlyOnceWith({
      kind: "project.coordinationRefresh",
      projectId: "project",
    });
  });

  it("opens a held thread separately and requires explicit confirmation to release it", () => {
    render(<CoordinationSettings />);
    fireEvent.click(screen.getByText("Regression"));
    expect(send).toHaveBeenLastCalledWith({ kind: "session.select", sessionId: "thread" });
    send.mockReset();
    click("review");
    fireEvent.click(screen.getByText("window.cancel"));
    expect(send).not.toHaveBeenCalled();
    click("review");
    click("confirmStopped");
    expect(send).toHaveBeenCalledExactlyOnceWith({
      kind: "project.coordinationResolve",
      projectId: "project",
      inspectionId: "held",
      confirmedStopped: true,
    });
  });

  it("checks the server on re-entry and shows no project controls on a remote project", () => {
    state.projects[0]!.executionEnv = "remote";
    state.connected = false;
    const view = render(<CoordinationSettings />);
    expect(screen.getByRole("alert").textContent).toBe("coordination.disconnected");
    expect(send).not.toHaveBeenCalled();
    state.connected = true;
    view.rerender(<CoordinationSettings />);
    expect(screen.queryByText("Toolkit")).toBeNull();
    expect(send).toHaveBeenCalledExactlyOnceWith({
      kind: "project.coordinationRefresh",
      projectId: "",
    });
  });
});
