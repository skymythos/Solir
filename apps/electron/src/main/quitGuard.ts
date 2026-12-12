import {
  dialog,
  type BrowserWindow,
  type MessageBoxOptions,
  type MessageBoxReturnValue,
} from "electron";

export interface ActiveWorkCounts {
  readonly activeRuns: number;
  readonly activePtys: number;
}

export interface BeforeQuitGuardDeps {
  readonly quitGuard: QuitGuardState;
  readonly confirmQuit: (counts: ActiveWorkCounts) => Promise<boolean>;
  readonly teardown: () => Promise<void>;
  readonly quitApp: () => void;
  readonly env?: NodeJS.ProcessEnv;
}

type QuitPhase = "idle" | "confirming" | "tearing-down" | "ready-to-quit";

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function parseNonNegativeInt(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  const floored = Math.floor(raw);
  if (floored <= 0) return 0;
  if (floored > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER;
  return floored;
}

export function parseActiveWorkPayload(raw: unknown): ActiveWorkCounts {
  if (!isRecord(raw)) {
    return { activeRuns: 0, activePtys: 0 };
  }
  return {
    activeRuns: parseNonNegativeInt(raw.activeRuns),
    activePtys: parseNonNegativeInt(raw.activePtys),
  };
}

export class QuitGuardState {
  private activeRuns = 0;
  private activePtys = 0;

  get activeRunCount(): number {
    return this.activeRuns;
  }

  get activePtyCount(): number {
    return this.activePtys;
  }

  get snapshot(): ActiveWorkCounts {
    return {
      activeRuns: this.activeRuns,
      activePtys: this.activePtys,
    };
  }

  setActiveWork(counts: ActiveWorkCounts): void {
    this.activeRuns = counts.activeRuns;
    this.activePtys = counts.activePtys;
  }

  reset(): void {
    this.activeRuns = 0;
    this.activePtys = 0;
  }
}

export function shouldPromptBeforeQuit(
  state: ActiveWorkCounts,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.SOLIR_SKIP_QUIT_CONFIRM === "1") return false;
  return state.activeRuns > 0 || state.activePtys > 0;
}

function formatWorkSegment(count: number, singular: string, plural: string): string {
  if (count === 1) return `1 ${singular}`;
  return `${count} ${plural}`;
}

function buildActiveWorkSummary(counts: ActiveWorkCounts): string {
  const segments: string[] = [];
  if (counts.activeRuns > 0) {
    segments.push(formatWorkSegment(counts.activeRuns, "active agent run", "active agent runs"));
  }
  if (counts.activePtys > 0) {
    segments.push(formatWorkSegment(counts.activePtys, "open terminal", "open terminals"));
  }
  if (segments.length === 0) {
    return "active background tasks";
  }
  return segments.join(" and ");
}

function buildQuitDialogOptions(counts: ActiveWorkCounts): MessageBoxOptions {
  const summary = buildActiveWorkSummary(counts);
  return {
    type: "warning",
    title: "Quit Solir",
    message: "Quit Solir while work is still running?",
    detail: `You have ${summary}. Quitting now will stop running agents and close active terminal sessions.`,
    buttons: ["Cancel", "Quit Anyway"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

function callShowBox(
  box: typeof dialog.showMessageBox,
  win: BrowserWindow | null,
  options: MessageBoxOptions
): Promise<MessageBoxReturnValue> {
  if (win !== null && !win.isDestroyed()) {
    return box(win, options);
  }
  return box(options);
}

async function showMessageBoxDialog(
  win: BrowserWindow | null,
  options: MessageBoxOptions,
  showBox?: typeof dialog.showMessageBox
): Promise<MessageBoxReturnValue> {
  if (showBox !== undefined) {
    return callShowBox(showBox, win, options);
  }
  if (win !== null && !win.isDestroyed()) {
    return dialog.showMessageBox(win, options);
  }
  return dialog.showMessageBox(options);
}

export async function confirmQuitWithActiveWork(
  win: BrowserWindow | null,
  counts: ActiveWorkCounts,
  showBox?: typeof dialog.showMessageBox
): Promise<boolean> {
  const options = buildQuitDialogOptions(counts);
  const result = await showMessageBoxDialog(win, options, showBox);
  return result.response === 1;
}

export function createBeforeQuitHandler(
  deps: BeforeQuitGuardDeps
): (event: { preventDefault(): void }) => void {
  let phase: QuitPhase = "idle";
  const beginTeardown = (): void => {
    phase = "tearing-down";
    void deps
      .teardown()
      .catch(() => undefined)
      .finally(() => {
        phase = "ready-to-quit";
        deps.quitApp();
      });
  };

  return (event) => {
    if (phase === "ready-to-quit") return;
    event.preventDefault();
    if (phase !== "idle") return;
    const counts = deps.quitGuard.snapshot;
    if (!shouldPromptBeforeQuit(counts, deps.env ?? process.env)) {
      beginTeardown();
      return;
    }
    phase = "confirming";
    void deps
      .confirmQuit(counts)
      .catch(() => false)
      .then((confirmed) => {
        if (!confirmed) {
          phase = "idle";
          return;
        }
        beginTeardown();
      });
  };
}
