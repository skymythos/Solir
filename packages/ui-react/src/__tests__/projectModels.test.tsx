import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished } from "vite-plus/test";
import { BootstrapResponseSchema, ClefOp, create, toBinary } from "@solir/protocol";
import { parent, sessionId, setup } from "../../../stave/src/testSupport/continuity";
import { preferenceServer } from "../../../stave/src/testSupport/threadPreferences";
import { StaveProvider, SolirWorkspace } from "../index";

afterEach(cleanup);

async function settings() {
  const env = await setup(
    {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [
              {
                id: parent.projectId,
                mainSessionId: sessionId,
                name: "Guide",
                dir: "/repo",
                isGitRepo: true,
              },
            ],
            sessions: [
              { ...parent, worktreeMode: "", worktreePath: "", model: "base", effort: "low" },
            ],
            clis: [
              {
                id: "codex",
                found: true,
                enabled: true,
                models: ["base", "other"],
                effortLevels: ["low", "high"],
              },
            ],
          })
        ),
    },
    true
  );
  onTestFinished(() => env.graph.dispose());
  const { writes } = preferenceServer(env);
  await env.dispatch({ kind: "project.select", projectId: parent.projectId });
  await env.dispatch({ kind: "nav.setSettingsSection", section: "projects" });
  render(
    <StaveProvider graph={env.graph}>
      <SolirWorkspace />
    </StaveProvider>
  );
  await waitFor(() => expect(env.state().coordinationRequest?.status).toBe("ready"));
  return { ...env, writes };
}

function choose(testId: string, name: RegExp) {
  const row = within(screen.getByTestId(testId));
  fireEvent.keyDown(row.getByRole("button", { name: /Select model/ }), { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("menuitemradio", { name }));
}

it("edits the coordinator and new thread models independently from project settings", async () => {
  const { state, writes, requests } = await settings();
  const coordinator = "project-coordinator-model";
  const threads = "project-thread-model";
  choose(threads, /^other$/i);
  await waitFor(() => expect(state().coordinationSettings?.newThreads?.model).toBe("other"));
  choose(threads, /^High$/);
  await waitFor(() => expect(state().coordinationSettings?.newThreads?.effort).toBe("high"));
  expect(state().selectedModel).toBe("base");
  expect(state().selectedEffort).toBe("low");
  choose(coordinator, /^other$/i);
  expect(state().selectedModel).toBe("other");
  expect(writes()).toHaveLength(2);
  choose(threads, /Use suggested models/i);
  await waitFor(() => expect(state().coordinationSettings?.newThreads).toBeUndefined());
  expect(writes().map((write) => write.expectedRevision)).toEqual(["0", "1", "2"]);
  expect(state().selectedModel).toBe("other");
  expect(requests(ClefOp.SESSION_SEND)).toHaveLength(0);
});
