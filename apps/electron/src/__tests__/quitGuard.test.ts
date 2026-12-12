import type {
  BaseWindow,
  BrowserWindow,
  dialog,
  MessageBoxOptions,
  MessageBoxReturnValue,
} from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  confirmQuitWithActiveWork,
  createBeforeQuitHandler,
  parseActiveWorkPayload,
  QuitGuardState,
  shouldPromptBeforeQuit,
} from "../main/quitGuard";

type ShowMessageBoxFn = typeof dialog.showMessageBox;

interface RecordedDialogCall {
  readonly hasWindow: boolean;
  readonly options: MessageBoxOptions;
}

function createFakeShowBox(response: number): {
  readonly showBox: ShowMessageBoxFn;
  readonly calls: RecordedDialogCall[];
} {
  const calls: RecordedDialogCall[] = [];
  const showBox: ShowMessageBoxFn = async (
    first: BaseWindow | MessageBoxOptions,
    second?: MessageBoxOptions
  ): Promise<MessageBoxReturnValue> => {
    if (second !== undefined) {
      calls.push({ hasWindow: true, options: second });
      return { response, checkboxChecked: false };
    }
    if ("message" in first) {
      calls.push({ hasWindow: false, options: first });
    }
    return { response, checkboxChecked: false };
  };
  return { showBox, calls };
}

function requireFirstCall(calls: readonly RecordedDialogCall[]): RecordedDialogCall {
  const first = calls[0];
  if (first === undefined) {
    throw new Error("Expected showMessageBox to be called");
  }
  return first;
}

function createFakeWindow(destroyed: boolean): BrowserWindow {
  return {
    isDestroyed: () => destroyed,
  } as unknown as BrowserWindow;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("Electron Quit Confirmation Guard", () => {
  it("parses active work payloads at L0 and fails safe to 0 on malformed inputs", () => {
    expect(parseActiveWorkPayload(null)).toEqual({ activeRuns: 0, activePtys: 0 });
    expect(parseActiveWorkPayload(undefined)).toEqual({ activeRuns: 0, activePtys: 0 });
    expect(parseActiveWorkPayload("invalid")).toEqual({ activeRuns: 0, activePtys: 0 });
    expect(parseActiveWorkPayload([2, 3])).toEqual({ activeRuns: 0, activePtys: 0 });
    expect(parseActiveWorkPayload({ activeRuns: -3, activePtys: -0 })).toEqual({
      activeRuns: 0,
      activePtys: 0,
    });
    expect(
      parseActiveWorkPayload({
        activeRuns: Number.NaN,
        activePtys: Number.POSITIVE_INFINITY,
      })
    ).toEqual({ activeRuns: 0, activePtys: 0 });
    expect(
      parseActiveWorkPayload({
        activeRuns: Number.NEGATIVE_INFINITY,
        activePtys: "2",
      })
    ).toEqual({ activeRuns: 0, activePtys: 0 });
    expect(parseActiveWorkPayload({ activeRuns: 2.9, activePtys: 1.4 })).toEqual({
      activeRuns: 2,
      activePtys: 1,
    });
    expect(parseActiveWorkPayload({ activeRuns: 4 })).toEqual({ activeRuns: 4, activePtys: 0 });
  });

  it("tracks active runs and PTYs in QuitGuardState", () => {
    const state = new QuitGuardState();
    expect(state.activeRunCount).toBe(0);
    expect(state.activePtyCount).toBe(0);
    expect(state.snapshot).toEqual({ activeRuns: 0, activePtys: 0 });

    state.setActiveWork(parseActiveWorkPayload({ activeRuns: 2, activePtys: 3 }));
    expect(state.activeRunCount).toBe(2);
    expect(state.activePtyCount).toBe(3);
    expect(state.snapshot).toEqual({ activeRuns: 2, activePtys: 3 });

    state.reset();
    expect(state.activeRunCount).toBe(0);
    expect(state.activePtyCount).toBe(0);
  });

  it("decides whether to prompt based on active work and SOLIR_SKIP_QUIT_CONFIRM", () => {
    expect(shouldPromptBeforeQuit({ activeRuns: 0, activePtys: 0 }, {})).toBe(false);
    expect(shouldPromptBeforeQuit({ activeRuns: 1, activePtys: 0 }, {})).toBe(true);
    expect(shouldPromptBeforeQuit({ activeRuns: 0, activePtys: 2 }, {})).toBe(true);
    expect(shouldPromptBeforeQuit({ activeRuns: 2, activePtys: 3 }, {})).toBe(true);
    expect(
      shouldPromptBeforeQuit({ activeRuns: 2, activePtys: 3 }, { SOLIR_SKIP_QUIT_CONFIRM: "1" })
    ).toBe(false);
    expect(
      shouldPromptBeforeQuit({ activeRuns: 1, activePtys: 0 }, { SOLIR_SKIP_QUIT_CONFIRM: "0" })
    ).toBe(true);
  });

  it("returns false on cancel (response 0) with clear dialog copy", async () => {
    const cancelMock = createFakeShowBox(0);
    const canceled = await confirmQuitWithActiveWork(
      null,
      { activeRuns: 2, activePtys: 1 },
      cancelMock.showBox
    );
    expect(canceled).toBe(false);
    expect(cancelMock.calls).toHaveLength(1);
    const call = requireFirstCall(cancelMock.calls);
    expect(call.hasWindow).toBe(false);
    expect(call.options.defaultId).toBe(0);
    expect(call.options.cancelId).toBe(0);
    expect(call.options.buttons).toEqual(["Cancel", "Quit Anyway"]);
    expect(call.options.detail).toContain("2 active agent runs");
    expect(call.options.detail).toContain("1 open terminal");
  });

  it("returns true on confirm (response 1) and handles live or destroyed windows", async () => {
    const confirmMock = createFakeShowBox(1);
    const confirmed = await confirmQuitWithActiveWork(
      createFakeWindow(false),
      { activeRuns: 1, activePtys: 3 },
      confirmMock.showBox
    );
    expect(confirmed).toBe(true);
    expect(confirmMock.calls).toHaveLength(1);
    const liveCall = requireFirstCall(confirmMock.calls);
    expect(liveCall.hasWindow).toBe(true);
    expect(liveCall.options.detail).toContain("1 active agent run");
    expect(liveCall.options.detail).toContain("3 open terminals");

    const destroyedMock = createFakeShowBox(1);
    const confirmedDestroyed = await confirmQuitWithActiveWork(
      createFakeWindow(true),
      { activeRuns: 0, activePtys: 2 },
      destroyedMock.showBox
    );
    expect(confirmedDestroyed).toBe(true);
    const destroyedCall = requireFirstCall(destroyedMock.calls);
    expect(destroyedCall.hasWindow).toBe(false);
    expect(destroyedCall.options.detail).toContain("2 open terminals");
  });

  it("keeps app alive on cancel and tears down cleanly once confirmed", async () => {
    const quitGuard = new QuitGuardState();
    quitGuard.setActiveWork({ activeRuns: 1, activePtys: 1 });
    const confirmQuit = vi.fn<() => Promise<boolean>>();
    const teardown = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const quitApp = vi.fn<() => void>();

    const onBeforeQuit = createBeforeQuitHandler({
      quitGuard,
      confirmQuit,
      teardown,
      quitApp,
      env: {},
    });

    confirmQuit.mockResolvedValueOnce(false);
    const firstEvent = { preventDefault: vi.fn<() => void>() };
    onBeforeQuit(firstEvent);
    expect(firstEvent.preventDefault).toHaveBeenCalledTimes(1);
    await flushMicrotasks();
    expect(confirmQuit).toHaveBeenCalledTimes(1);
    expect(teardown).not.toHaveBeenCalled();
    expect(quitApp).not.toHaveBeenCalled();

    confirmQuit.mockResolvedValueOnce(true);
    const secondEvent = { preventDefault: vi.fn<() => void>() };
    onBeforeQuit(secondEvent);
    expect(secondEvent.preventDefault).toHaveBeenCalledTimes(1);
    await flushMicrotasks();
    expect(confirmQuit).toHaveBeenCalledTimes(2);
    expect(teardown).toHaveBeenCalledTimes(1);
    expect(quitApp).toHaveBeenCalledTimes(1);

    const finalEvent = { preventDefault: vi.fn<() => void>() };
    onBeforeQuit(finalEvent);
    expect(finalEvent.preventDefault).not.toHaveBeenCalled();
  });

  it("skips confirmation when idle or skipped via env and prevents stacked dialogs", async () => {
    const quitGuard = new QuitGuardState();
    const resolvers: Array<(value: boolean) => void> = [];
    const confirmQuit = vi.fn<() => Promise<boolean>>(
      () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve);
        })
    );
    const teardown = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const quitApp = vi.fn<() => void>();

    quitGuard.setActiveWork({ activeRuns: 2, activePtys: 0 });
    const guarded = createBeforeQuitHandler({
      quitGuard,
      confirmQuit,
      teardown,
      quitApp,
      env: {},
    });

    const first = { preventDefault: vi.fn<() => void>() };
    const duplicate = { preventDefault: vi.fn<() => void>() };
    guarded(first);
    guarded(duplicate);
    expect(first.preventDefault).toHaveBeenCalledTimes(1);
    expect(duplicate.preventDefault).toHaveBeenCalledTimes(1);
    expect(confirmQuit).toHaveBeenCalledTimes(1);

    resolvers[0]?.(false);
    await flushMicrotasks();
    expect(teardown).not.toHaveBeenCalled();

    const skippedTeardown = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const skippedQuit = vi.fn<() => void>();
    const skippedConfirm = vi.fn<() => Promise<boolean>>();
    const skippedHandler = createBeforeQuitHandler({
      quitGuard,
      confirmQuit: skippedConfirm,
      teardown: skippedTeardown,
      quitApp: skippedQuit,
      env: { SOLIR_SKIP_QUIT_CONFIRM: "1" },
    });
    const skippedEvent = { preventDefault: vi.fn<() => void>() };
    skippedHandler(skippedEvent);
    await flushMicrotasks();
    expect(skippedConfirm).not.toHaveBeenCalled();
    expect(skippedTeardown).toHaveBeenCalledTimes(1);
    expect(skippedQuit).toHaveBeenCalledTimes(1);
  });
});
