import { afterEach, describe, expect, it, onTestFinished } from "vite-plus/test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import {
  AgentProfileSchema,
  AutomationSchema,
  BootstrapResponseSchema,
  ClefOp,
  create,
  CreateSessionRequestSchema,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  DeleteAutomationRequestSchema,
  DeleteAutomationResponseSchema,
  DeleteProfileRequestSchema,
  DeleteProfileResponseSchema,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ListFilesResponseSchema,
  ListProjectArtifactsResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksResponseSchema,
  ProjectDiffResponseSchema,
  ProjectMemoryResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  RunAutomationRequestSchema,
  SessionSchema,
  toArrayBuffer,
  toBinary,
  TurnEventSchema,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { SolirWorkspace, StaveProvider } from "../index";

function makeWorkspaceCatalogUiGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const createdSessions: { readonly title: string; readonly agentProfileId: string }[] = [];
  const ranAutomationIds: string[] = [];
  let profSeq = 0;
  let autoSeq = 0;

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
  };

  const rpcHandlers: Readonly<Record<number, (reqId: string, payload: Uint8Array) => void>> = {
    [ClefOp.SESSION_BOOTSTRAP]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [
              {
                id: "proj-core",
                name: "solir-core",
                dir: "/repo/solir-core",
                dirs: ["/repo/solir-core"],
                branch: "main",
                coordinatorTool: "claude",
                isGitRepo: true,
                archived: false,
              },
            ],
            sessions: [
              {
                id: "sess-1",
                title: "Main Chat",
                projectId: "proj-core",
                toolId: "claude",
                updatedAt: "2026-12-12T10:00:00Z",
              },
            ],
            profiles: [],
            automations: [],
          })
        )
      );
    },
    [ClefOp.SESSION_LOAD_BLOCKS]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, { blocks: [], latestSeq: 0n, hasMore: false })
        )
      );
    },
    [ClefOp.PROJECT_DIFF]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ProjectDiffResponseSchema,
          create(ProjectDiffResponseSchema, { projectId: "proj-core", files: [] })
        )
      );
    },
    [ClefOp.PROJECT_LIST_FILES]: (reqId) => {
      replyOk(
        reqId,
        toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, { files: [] }))
      );
    },
    [ClefOp.PROJECT_LIST_THREADS]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ListThreadsResponseSchema,
          create(ListThreadsResponseSchema, { projectId: "proj-core", threads: [] })
        )
      );
    },
    [ClefOp.PROJECT_MEMORY_GET]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ProjectMemoryResponseSchema,
          create(ProjectMemoryResponseSchema, {
            projectId: "proj-core",
            content: "",
            revision: "rev-0",
          })
        )
      );
    },
    [ClefOp.PROJECT_ARTIFACTS_LIST]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ListProjectArtifactsResponseSchema,
          create(ListProjectArtifactsResponseSchema, { projectId: "proj-core", artifacts: [] })
        )
      );
    },
    [ClefOp.SESSION_CREATE]: (reqId, payload) => {
      const req = fromBinary(CreateSessionRequestSchema, payload);
      createdSessions.push({ title: req.title, agentProfileId: req.agentProfileId });
      replyOk(
        reqId,
        toBinary(
          SessionSchema,
          create(SessionSchema, {
            id: `sess-emp-${createdSessions.length}`,
            title: req.title,
            projectId: req.projectId,
            toolId: req.toolId || "claude",
            agentProfileId: req.agentProfileId,
            updatedAt: "2026-12-12T10:05:00Z",
          })
        )
      );
    },
    [ClefOp.PROFILES_UPSERT]: (reqId, payload) => {
      const req = fromBinary(AgentProfileSchema, payload);
      profSeq += 1;
      const id = req.id || `prof-ui-${profSeq}`;
      replyOk(
        reqId,
        toBinary(
          AgentProfileSchema,
          create(AgentProfileSchema, {
            id,
            name: req.name,
            role: req.role,
            description: req.description,
            defaultToolId: req.defaultToolId || "claude",
            systemPrompt: req.systemPrompt,
            completedCount: req.completedCount,
          })
        )
      );
    },
    [ClefOp.PROFILES_DELETE]: (reqId, payload) => {
      const req = fromBinary(DeleteProfileRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          DeleteProfileResponseSchema,
          create(DeleteProfileResponseSchema, { profileId: req.profileId, deleted: true })
        )
      );
    },
    [ClefOp.AUTOMATIONS_UPSERT]: (reqId, payload) => {
      const req = fromBinary(AutomationSchema, payload);
      autoSeq += 1;
      const id = req.id || `auto-ui-${autoSeq}`;
      replyOk(
        reqId,
        toBinary(
          AutomationSchema,
          create(AutomationSchema, {
            id,
            name: req.name,
            projectId: req.projectId,
            toolId: req.toolId || "claude",
            prompt: req.prompt,
            schedule: req.schedule || "manual",
            enabled: req.enabled,
          })
        )
      );
    },
    [ClefOp.AUTOMATIONS_DELETE]: (reqId, payload) => {
      const req = fromBinary(DeleteAutomationRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          DeleteAutomationResponseSchema,
          create(DeleteAutomationResponseSchema, { automationId: req.automationId, deleted: true })
        )
      );
    },
    [ClefOp.AUTOMATIONS_RUN]: (reqId, payload) => {
      const req = fromBinary(RunAutomationRequestSchema, payload);
      ranAutomationIds.push(req.automationId);
      replyOk(
        reqId,
        toBinary(
          TurnEventSchema,
          create(TurnEventSchema, {
            sessionId: `sess-auto-${req.automationId}`,
            runId: "run-ui-auto-1",
          })
        )
      );
    },
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        rpcHandlers[req.op]?.(req.reqId, req.payload);
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  const native: NativeModules = {
    cache: {
      async get() {
        return null;
      },
      async put() {},
      async evict() {},
    },
    storage: { getString: () => null, setString() {}, remove() {} },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link,
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret() {},
    },
    trust: {
      async publicKey() {
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "11".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({ native, capabilities });
  onTestFinished(() => graph.dispose());
  return { graph, createdSessions, ranAutomationIds };
}

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(cleanup);

const catalogViews = {
  employees: () => import("../components/workspace/EmployeesSubView"),
  automation: () => import("../components/workspace/AutomationSubView"),
};

async function renderCatalog(tab: keyof typeof catalogViews) {
  const fixture = makeWorkspaceCatalogUiGraph();
  const { graph } = fixture;
  await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
  await graph.dispatcher.dispatch({ kind: "nav.setTab", tab });
  const view = render(
    <StaveProvider graph={graph}>
      <SolirWorkspace />
    </StaveProvider>
  );
  await act(async () => {
    await catalogViews[tab]();
  });
  return { ...fixture, view };
}

describe("Employee & Automation creation UI + Chat seed flows", () => {
  it("supports creating, editing, chatting with, deleting employees and seeding chat creation", async () => {
    const { graph, createdSessions, view } = await renderCatalog("employees");

    const createBtns = await view.findAllByRole("button", { name: "New Agent" });
    expect(createBtns).toHaveLength(1);
    expect(view.getAllByRole("button", { name: "Create via Chat" })).toHaveLength(1);
    fireEvent.click(createBtns[0]!);

    const dialog = await view.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), {
      target: { value: "Release Guardian" },
    });
    fireEvent.change(within(dialog).getByLabelText("Role"), {
      target: { value: "QA Lead" },
    });
    fireEvent.change(within(dialog).getByLabelText("Description"), {
      target: { value: "Audits release readiness" },
    });
    fireEvent.change(within(dialog).getByLabelText("System Prompt"), {
      target: { value: "Verify every test gate" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save role" }));

    const card = await view.findByTestId("solir-employee-card-prof-ui-1");
    expect(within(card).getByText("Release Guardian")).toBeTruthy();
    expect(view.getAllByRole("button", { name: "New Agent" })).toHaveLength(1);
    expect(view.getAllByRole("button", { name: "Create via Chat" })).toHaveLength(1);

    fireEvent.click(within(card).getByRole("button", { name: "Edit agent" }));
    const editDialog = await view.findByRole("dialog");
    fireEvent.change(within(editDialog).getByLabelText("Name"), {
      target: { value: "Release Guardian v2" },
    });
    fireEvent.click(within(editDialog).getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(within(card).getByText("Release Guardian v2")).toBeTruthy();
    });

    fireEvent.click(within(card).getByRole("button", { name: "Chat" }));
    await waitFor(() => {
      expect(createdSessions).toHaveLength(0);
      expect(graph.getState().composerRoleId).toBe("prof-ui-1");
    });
    expect(graph.getState().activeTab).toBe("chat");

    await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "employees" });
    const cardAgain = await view.findByTestId("solir-employee-card-prof-ui-1");
    fireEvent.click(within(cardAgain).getByRole("button", { name: "Delete agent" }));
    await waitFor(() => {
      expect(view.queryByTestId("solir-employee-card-prof-ui-1")).toBeNull();
    });

    const chatCreateBtns = view.getAllByRole("button", { name: "Create via Chat" });
    expect(chatCreateBtns).toHaveLength(1);
    fireEvent.click(chatCreateBtns[0]!);
    await waitFor(() => {
      expect(graph.getState().activeTab).toBe("chat");
    });
    const composer = view.container.querySelector(
      "#solir-composer-input"
    ) as HTMLTextAreaElement | null;
    expect(composer?.value).toContain("agent");
  });

  it("supports creating, toggling, running, deleting automations and Spotlight quick actions", async () => {
    const { graph, ranAutomationIds, view } = await renderCatalog("automation");

    const createAutomationBtns = await view.findAllByRole("button", { name: "New Automation" });
    expect(createAutomationBtns).toHaveLength(1);
    expect(view.getAllByRole("button", { name: "Create via Chat" })).toHaveLength(1);
    fireEvent.click(createAutomationBtns[0]!);
    const dialog = await view.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), {
      target: { value: "Nightly Audit" },
    });
    fireEvent.change(within(dialog).getByLabelText("Prompt"), {
      target: { value: "Run full audit checks" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create Automation" }));

    const card = await view.findByTestId("solir-automation-card-auto-ui-1");
    expect(within(card).getByText("Nightly Audit")).toBeTruthy();
    expect(view.getAllByRole("button", { name: "New Automation" })).toHaveLength(1);
    expect(view.getAllByRole("button", { name: "Create via Chat" })).toHaveLength(1);

    fireEvent.click(within(card).getByRole("switch", { name: "Nightly Audit" }));
    await waitFor(() => {
      expect(within(card).getByText("Disabled")).toBeTruthy();
    });

    fireEvent.click(within(card).getByRole("button", { name: "Run" }));
    await waitFor(() => {
      expect(ranAutomationIds).toEqual(["auto-ui-1"]);
    });
    expect(graph.getState().activeTab).toBe("chat");
    expect(graph.getState().activeSessionId).toBe("sess-auto-auto-ui-1");

    await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "automation" });
    const cardAgain = await view.findByTestId("solir-automation-card-auto-ui-1");
    fireEvent.click(within(cardAgain).getByRole("button", { name: "Delete automation" }));
    await waitFor(() => {
      expect(view.queryByTestId("solir-automation-card-auto-ui-1")).toBeNull();
    });

    const chatAutomationBtns = view.getAllByRole("button", { name: "Create via Chat" });
    expect(chatAutomationBtns).toHaveLength(1);
    fireEvent.click(chatAutomationBtns[0]!);
    await waitFor(() => {
      expect(graph.getState().activeTab).toBe("chat");
    });
    const composer = view.container.querySelector(
      "#solir-composer-input"
    ) as HTMLTextAreaElement | null;
    expect(composer?.value).toContain("automation");

    await graph.dispatcher.dispatch({ kind: "ui.setSpotlight", open: true });
    const spotDialog = await view.findByRole("dialog");
    fireEvent.click(within(spotDialog).getByRole("button", { name: "New Agent" }));
    await waitFor(() => {
      expect(graph.getState().employeeEditorOpen).toBe(true);
    });
    await graph.dispatcher.dispatch({ kind: "ui.setEmployeeEditor", open: false });

    await graph.dispatcher.dispatch({ kind: "ui.setSpotlight", open: true });
    const spotDialog2 = await view.findByRole("dialog");
    fireEvent.click(within(spotDialog2).getByRole("button", { name: "New Automation" }));
    await waitFor(() => {
      expect(graph.getState().automationEditorOpen).toBe(true);
    });
  });
});
