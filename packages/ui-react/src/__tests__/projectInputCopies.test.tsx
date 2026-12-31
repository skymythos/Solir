import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  fromBinary,
  InputAction,
  ProjectSchema,
  ProjectInputsRequestSchema,
  ProjectInputsResponseSchema,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import { parent, sessionId, setup } from "../../../stave/src/testSupport/continuity";
import { SolirWorkspace, StaveProvider } from "../index";
import { ProjectInputs } from "../components/ui/ProjectInputs";

afterEach(cleanup);
const projectId = parent.projectId;
const project = { id: projectId, name: "Handbook", dir: "/repo", mainSessionId: sessionId };
const main = { ...parent, worktreePath: "", worktreeMode: "" };
const first = { path: "guide.txt", revision: "v1", size: 5n };
const read = (req: RpcRequest) => fromBinary(ProjectInputsRequestSchema, req.payload);

function server() {
  let files = [first];
  let pending: typeof files = [];
  function handle(req: RpcRequest) {
    const input = read(req);
    if (input.action === InputAction.PREPARE) pending = input.files;
    if (input.action === InputAction.PUBLISH)
      files = pending.map((item) => ({ ...item, revision: "v2" }));
    if (input.action === InputAction.REMOVE) files = [];
    return toBinary(
      ProjectInputsResponseSchema,
      create(ProjectInputsResponseSchema, {
        projectId,
        files,
        batch: "binding",
        preview: "Saved copy",
      })
    );
  }
  return handle;
}

async function openContext() {
  const handle = server();
  const env = await setup(
    {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [project],
            sessions: [main],
          })
        ),
      [ClefOp.PROJECT_INPUTS]: handle,
    },
    true
  );
  onTestFinished(() => env.graph.dispose());
  await env.dispatch({ kind: "project.select", projectId });
  const viewKey = env.state().sessionViewKey;
  await env.dispatch({ kind: "project.threads", pane: "files", id: "", viewKey });
  const screenRoot = render(
    <StaveProvider graph={env.graph}>
      <ProjectInputs projectId={projectId} />
    </StaveProvider>
  );
  await screen.findByText(first.path);
  const calls = () => env.requests(ClefOp.PROJECT_INPUTS);
  const actions = () => calls().map((req) => read(req).action);
  return { ...env, handle, calls, actions, viewKey, screenRoot };
}

function choose(file: File) {
  fireEvent.change(screen.getByTestId("input-files"), { target: { files: [file] } });
}

it("requires replacement consent and sends only the reviewed revision, then previews and removes its successor", async () => {
  const { calls, actions, requests } = await openContext();
  const file = new File(["updated"], first.path);
  choose(file);
  expect(screen.getByText("Replace these project copies?")).toBeTruthy();
  fireEvent.click(screen.getByText("Cancel"));
  expect(actions()).toEqual([InputAction.LIST]);
  choose(file);
  fireEvent.click(screen.getByText("Replace"));
  await screen.findByText("Project context updated.");
  expect(read(calls()[1]!)).toMatchObject({ projectId, files: [{ ...first, size: 7n }] });
  expect(new TextDecoder().decode(read(calls()[2]!).content)).toBe("updated");
  expect(actions().slice(1, 4)).toEqual([
    InputAction.PREPARE,
    InputAction.APPEND,
    InputAction.PUBLISH,
  ]);
  fireEvent.click(await screen.findByText(first.path));
  expect(await screen.findByText("Saved copy")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove guide.txt" }));
  fireEvent.click(screen.getByText("Remove"));
  await waitFor(() => expect(actions()).toContain(InputAction.REMOVE));
  expect(
    calls()
      .map(read)
      .find((c) => c.action === InputAction.REMOVE)?.files[0]?.revision
  ).toBe("v2");
  expect(requests(ClefOp.PROJECT_WRITE_FILE)).toHaveLength(0);
});

it("drops hidden folder entries and cancels a late prepare after leaving Context", async () => {
  const { paused, reply, calls, handle, actions, screenRoot } = await openContext();
  paused.add(ClefOp.PROJECT_INPUTS);
  const files = ["notes/plan.md", "notes/.env", "notes/node_modules/pkg/a"].map((path) =>
    Object.defineProperty(new File(["x"], "file"), "webkitRelativePath", { value: path })
  );
  fireEvent.change(screen.getByTestId("input-folder"), { target: { files } });
  await waitFor(() => expect(actions()).toContain(InputAction.PREPARE));
  const pending = calls().at(-1)!;
  expect(read(pending).files.map((item) => item.path)).toEqual(["notes/plan.md"]);
  screenRoot.unmount();
  paused.delete(ClefOp.PROJECT_INPUTS);
  await act(async () => {
    reply(pending.reqId, handle(pending));
  });
  await waitFor(() =>
    expect(actions()).toEqual([InputAction.LIST, InputAction.PREPARE, InputAction.CANCEL])
  );
});

async function startWithFiles(name: string) {
  const env = await setup(
    {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [project],
            sessions: [main],
          })
        ),
      [ClefOp.PROJECT_INPUTS]: server(),
    },
    true
  );
  onTestFinished(() => env.graph.dispose());
  const dialog = (open: boolean) => env.dispatch({ kind: "ui.setNewProjectDialog", open });
  await dialog(true);
  env.paused.add(ClefOp.PROJECT_CREATE);
  render(
    <StaveProvider graph={env.graph}>
      <SolirWorkspace />
    </StaveProvider>
  );
  fireEvent.change(screen.getByLabelText("Project Name"), { target: { value: project.name } });
  choose(new File(["draft"], name));
  expect(screen.getByText(name)).toBeTruthy();
  const attempts = () => env.requests(ClefOp.PROJECT_INPUTS).map(read);
  expect(attempts()).toEqual([]);
  fireEvent.click(screen.getByTestId("project-create"));
  await waitFor(() => expect(env.requests(ClefOp.PROJECT_CREATE)).toHaveLength(1));
  const finish = () =>
    act(async () => {
      const [createRequest] = env.requests(ClefOp.PROJECT_CREATE);
      env.reply(createRequest!.reqId, toBinary(ProjectSchema, create(ProjectSchema, project)));
    });
  return { ...env, dialog, finish, attempts };
}

it("transfers the selection to the new project once and only after creation", async () => {
  const { finish, attempts, state } = await startWithFiles("starter.md");
  await finish();
  await screen.findByText("Project context updated.");
  expect(state().projectThreads.pane).toBe("files");
  expect(attempts().filter((req) => req.action === InputAction.PREPARE)).toMatchObject([
    { projectId, files: [{ path: "starter.md", revision: "" }] },
  ]);
  expect(attempts().filter((req) => req.action === InputAction.PUBLISH)).toHaveLength(1);
});

it("keeps an existing same-name copy intact until replacement is confirmed", async () => {
  const { finish, attempts } = await startWithFiles(first.path);
  await finish();
  await screen.findByText("Replace these project copies?");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(attempts().every((req) => req.action === InputAction.LIST)).toBe(true);
});

it("does not attach a late create response to a reopened draft or any other context", async () => {
  const { finish, attempts, dialog, state } = await startWithFiles("private.md");
  await act(async () => {
    await dialog(false);
    await dialog(true);
  });
  await finish();
  expect(state().newProjectDialogOpen).toBe(true);
  expect(state().projectCreatedFrom).toBeUndefined();
  expect(screen.queryByText("private.md")).toBeNull();
  expect(attempts()).toEqual([]);
});

it("abandons the initial files after leaving and returning while project refresh is in flight", async () => {
  const { paused, requests, finish, reply, attempts, dispatch, state } =
    await startWithFiles("local.md");
  paused.add(ClefOp.PROJECT_LIST_THREADS);
  const previous = requests(ClefOp.PROJECT_LIST_THREADS).length;
  await finish();
  await waitFor(() =>
    expect(requests(ClefOp.PROJECT_LIST_THREADS).length).toBeGreaterThan(previous)
  );
  const refresh = requests(ClefOp.PROJECT_LIST_THREADS)[previous]!;
  expect(state().projectCreatedFrom?.projectId).toBe(projectId);
  paused.delete(ClefOp.PROJECT_LIST_THREADS);
  await act(async () => {
    await dispatch({ kind: "nav.setTab", tab: "settings" });
    await dispatch({ kind: "nav.setTab", tab: "chat" });
    reply(refresh.reqId, new Uint8Array());
  });
  expect(attempts().some((req) => req.action === InputAction.PREPARE)).toBe(false);
  expect(state().projectCreatedFrom).toBeUndefined();
});

it("revokes an in-flight create when its editor leaves and returns before the receipt", async () => {
  const { dispatch, finish, state, attempts } = await startWithFiles("earlier.md");
  const draft = state().projectDraftRevision;
  await act(async () => {
    await dispatch({ kind: "nav.setTab", tab: "settings" });
    await dispatch({ kind: "nav.setTab", tab: "chat" });
  });
  expect(state().projectDraftRevision).toBeGreaterThan(draft);
  await finish();
  expect(state().projectCreatedFrom).toBeUndefined();
  expect(attempts()).toEqual([]);
});
