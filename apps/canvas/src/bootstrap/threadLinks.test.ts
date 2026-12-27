import { afterEach, expect, it, vi } from "vite-plus/test";
import { attachThreadLinks } from "./threadLinks";

afterEach(() => vi.unstubAllGlobals());

const trigger = () => window.dispatchEvent(new Event("solir:thread-link"));

function install(ready = Promise.resolve()) {
  const invoke = vi.fn<() => Promise<string | undefined>>();
  vi.stubGlobal("solirHost", "tauri-2");
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const dispatch = vi.fn(async () => {});
  const dispose = attachThreadLinks({ dispatcher: { dispatch } }, ready);
  return { invoke, dispatch, dispose };
}
it("drains one host slot at a time and coalesces events while another link is pending", async ({
  onTestFinished,
}) => {
  const { invoke, dispatch, dispose } = install();
  onTestFinished(() => dispose?.());
  let finish!: (value: string) => void;
  invoke.mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = resolve;
    })
  );
  invoke.mockResolvedValueOnce("solir://thread/b#second");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  trigger();
  trigger();
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledOnce();
  finish("solir://thread/a");
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  expect(dispatch.mock.calls).toEqual([
    [{ kind: "conversation.open", href: "solir://thread/a" }],
    [{ kind: "conversation.open", href: "solir://thread/b#second" }],
  ]);
  expect(invoke).toHaveBeenCalledTimes(2);
});
it("ignores malformed URLs and drops in-flight replies once the canvas closes", async ({
  onTestFinished,
}) => {
  const { invoke, dispatch, dispose } = install();
  onTestFinished(() => dispose?.());
  invoke.mockResolvedValueOnce("solir://thread/x?send=1");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  let finish!: (value: string) => void;
  invoke.mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = resolve;
    })
  );
  trigger();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  dispose?.();
  finish("solir://thread/a#late");
  trigger();
  await Promise.resolve();
  expect(dispatch).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledTimes(2);
});
it("never drains the host slot when a window closes before bootstrap", async () => {
  const { invoke, dispose } = install();
  trigger();
  dispose?.();
  await Promise.resolve();
  expect(invoke).not.toHaveBeenCalled();
});
