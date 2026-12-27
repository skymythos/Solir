import { describe, expect, it } from "vite-plus/test";
import { parseExternalAppIntent, selectedFile, fileHandlers } from "./index";
import { createFileViewerController } from "./controllers/fileViewers";
import { workbenchTest, testDataViewer } from "./controllers/workbenchTest";

function harness() {
  const env = workbenchTest("demo.JSON");
  const { store, ctx } = env;
  const file = () => selectedFile(store.getState());
  const controller = createFileViewerController(ctx);
  store.setState({ plugins: [testDataViewer()] });
  const inspect = {
    kind: "viewer.switch",
    action: "inspect",
    requestId: file().requestId,
    handler: "tree",
  } as const;
  const grant = { ...inspect, action: "open", grant: "once" } as const;
  return {
    ...env,
    ...controller,
    select: controller.handlers["viewer.switch"],
    file,
    inspect,
    grant,
  };
}
const ready = {
  status: "ready",
  content: "[1]",
  format: "json",
  handler: "tree",
  receipt: "commit",
  revision: "v1",
};
const ask = { status: "ask", handler: "tree", receipt: "approve", revision: "v1" };

describe("Extension viewers", () => {
  it("only lists trusted installed handlers with a matching extension", () => {
    const active = testDataViewer();
    expect(fileHandlers([active], "file.JSON")[0]?.plugin).toBe("Data");
    expect(fileHandlers([active], "file.json.gz")).toHaveLength(0);
    for (const patch of [{ installed: false }, { enabled: false }, { signatureVerified: false }])
      expect(fileHandlers([{ ...active, ...patch }], "d.json")).toHaveLength(0);
    expect(() =>
      parseExternalAppIntent({ kind: "viewer.switch", action: "open", grant: "always" })
    ).toThrow();
  });
  it("never promotes a single opening to a preference even if a receipt is returned", async () => {
    const { call, file, select, inspect, grant, dispose } = harness();
    call.mockResolvedValueOnce(ask).mockResolvedValueOnce(ready);
    await select(inspect);
    await select(grant);
    expect(call).toHaveBeenCalledTimes(2);
    expect(file().viewer?.status).toBe("ready");
    dispose();
  });
  it("binds consent and preference to the successful foreground render", async () => {
    const { call, file, select, inspect, grant, dispose } = harness();
    call
      .mockResolvedValueOnce(ask)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce({ status: "committed" });
    await select(grant);
    expect(call).not.toHaveBeenCalled();
    await select(inspect);
    expect(file().viewer?.status).toBe("ask");
    await select({ ...grant, grant: "always" });
    expect(call.mock.calls[1]?.[0].reqInit).toMatchObject({
      action: "open",
      grant: "always",
      receipt: "approve",
      path: "demo.JSON",
      revision: "v1",
    });
    expect(call.mock.calls[2]?.[0].reqInit).toMatchObject({ action: "commit", receipt: "commit" });
    expect(file().viewer).toEqual({
      status: "ready",
      content: "[1]",
      format: "json",
      handler: "tree",
    });
    dispose();
  });
  it("discards a reply after switching files and never stores the preference", async () => {
    const { visit, call, file, select, inspect, dispose } = harness();
    call.mockResolvedValueOnce(ready);
    const result = select(inspect);
    visit("other.json");
    await result;
    expect(file().viewer).toBeUndefined();
    expect(call).toHaveBeenCalledTimes(1);
    dispose();
  });
  it("keeps the built-in viewer when a copy loses its project", async () => {
    const { store, call, select, inspect, dispose } = harness();
    store.setState({ projects: [] });
    await select(inspect);
    expect(call).not.toHaveBeenCalled();
    dispose();
  });
  it("leaves drafts and explicit line destinations in the built-in viewer", async () => {
    const { visit, call, file, select, inspect, dispose } = harness();
    for (const patch of [
      { draft: "changed" },
      { highlightLine: 2 },
      { truncated: true },
      { redacted: true },
    ]) {
      visit("test.json", patch);
      await select({ ...inspect, requestId: file().requestId, handler: undefined });
    }
    expect(call).not.toHaveBeenCalled();
    dispose();
  });
  it("honors a return to built-in while waiting and hides a disabled handler", async () => {
    const { call, store, file, select, inspect, dispose } = harness();
    call
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce({ status: "builtin", revision: "v1" })
      .mockResolvedValueOnce(ask);
    const result = select(inspect);
    await select({ ...inspect, action: "builtin", handler: undefined });
    await result;
    expect(file().viewer?.status).toBe("builtin");
    await select(inspect);
    store.setState({ plugins: [] });
    expect(file().viewer).toBeUndefined();
    expect(call).toHaveBeenCalledTimes(3);
    dispose();
  });
});
