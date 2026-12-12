import path from "node:path";
import {
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  Tray,
  type BrowserWindowConstructorOptions,
  type MenuItemConstructorOptions,
} from "electron";
import type { TrayStatusSnapshot } from "../shared/bridgeContract";
import { SOLIR_APP_HOST, SOLIR_ENTRY_URL, SOLIR_SCHEME } from "./solirProtocolResolver";

export const MINI_OVERLAY_SHORTCUT = "Alt+Space";
export const MINI_OVERLAY_WIDTH = 620;
export const MINI_OVERLAY_HEIGHT = 148;
const SOLIR_TRAY_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAANElEQVR4nGNgGPbgPxRTpJksQ9A1k2QINg1EG4KuEBsbryEUG0CxF7BpoFpMkAUo0jxEAADy1jPNX6gZjgAAAABJRU5ErkJggg==";

export interface OverlayHostWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  show(): void;
  hide(): void;
  focus(): void;
  close(): void;
  once(event: "closed", listener: () => void): void;
}
export interface MiniOverlayCoordinatorOptions<TWin extends OverlayHostWindow> {
  readonly createWindow: (url: string) => TWin;
  readonly onPromptSubmit: (prompt: string) => void;
  readonly onFocusMainWindow?: () => void;
}
export interface TrayMenuDescriptorItem {
  readonly id: string;
  readonly label?: string;
  readonly accelerator?: string;
  readonly enabled?: boolean;
  readonly type?: "normal" | "separator";
}
export interface SolirTrayControllerOptions {
  readonly onOpenSolir: () => void;
  readonly onToggleOverlay: () => void;
  readonly onOpenApprovals: () => void;
  readonly onQuit: () => void;
  readonly env?: NodeJS.ProcessEnv;
}

function noop(): void {}
export function buildMiniOverlayUrl(): string {
  const parsed = new URL(SOLIR_ENTRY_URL);
  parsed.searchParams.set("overlay", "1");
  return parsed.toString();
}
export function shouldRegisterGlobalShortcuts(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SOLIR_SKIP_GLOBAL_SHORTCUTS !== "1" && env.SOLIR_SKIP_QUIT_CONFIRM !== "1";
}
export function shouldMountTray(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SOLIR_SKIP_QUIT_CONFIRM !== "1";
}
function isAllowedSolirUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === `${SOLIR_SCHEME}:` && parsed.hostname === SOLIR_APP_HOST;
  } catch {
    return false;
  }
}
function sanitizeCount(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}
function formatPlural(count: number, singular: string, plural: string): string {
  if (count === 1) return `1 ${singular}`;
  return `${count} ${plural}`;
}

export class MiniOverlayCoordinator<TWin extends OverlayHostWindow = OverlayHostWindow> {
  private win: TWin | null = null;
  constructor(private readonly options: MiniOverlayCoordinatorOptions<TWin>) {}
  get isVisible(): boolean {
    return this.win !== null && !this.win.isDestroyed() && this.win.isVisible();
  }
  show(): boolean {
    if (this.win === null || this.win.isDestroyed()) {
      const created = this.options.createWindow(buildMiniOverlayUrl());
      this.win = created;
      created.once("closed", () => {
        if (this.win === created) this.win = null;
      });
    }
    this.win.show();
    this.win.focus();
    return true;
  }
  hide(): boolean {
    if (this.win !== null && !this.win.isDestroyed()) this.win.hide();
    return false;
  }
  toggle(): boolean {
    if (this.isVisible) return this.hide();
    return this.show();
  }
  submitPrompt(rawPrompt: string): boolean {
    const prompt = rawPrompt.trim();
    if (!prompt) return false;
    this.hide();
    this.options.onFocusMainWindow?.();
    this.options.onPromptSubmit(prompt);
    return true;
  }
  dispose(): void {
    const current = this.win;
    this.win = null;
    if (current !== null && !current.isDestroyed()) current.close();
  }
}

export function createElectronMiniOverlayWindow(preloadPath: string, url: string): BrowserWindow {
  const base: BrowserWindowConstructorOptions = {
    width: MINI_OVERLAY_WIDTH,
    height: MINI_OVERLAY_HEIGHT,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: true,
    webPreferences: {
      preload: path.resolve(preloadPath),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  };
  let opts = base;
  if (process.platform === "darwin")
    opts = { ...base, vibrancy: "hud", visualEffectState: "active" };
  const win = new BrowserWindow(opts);
  if (process.platform === "darwin") win.setAlwaysOnTop(true, "floating");
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (ev, nextUrl) => {
    if (!isAllowedSolirUrl(nextUrl)) ev.preventDefault();
  });
  win.on("blur", () => {
    if (!win.isDestroyed() && win.isVisible()) win.hide();
  });
  void win.loadURL(url);
  return win;
}

export function registerMiniOverlayShortcut(
  coordinator: MiniOverlayCoordinator<OverlayHostWindow>,
  env: NodeJS.ProcessEnv = process.env
): () => void {
  if (!shouldRegisterGlobalShortcuts(env)) return noop;
  globalShortcut.register(MINI_OVERLAY_SHORTCUT, () => coordinator.toggle());
  return () => globalShortcut.unregister(MINI_OVERLAY_SHORTCUT);
}

export class TrayStatusModel {
  private activeRuns = 0;
  private pendingApprovals = 0;
  get snapshot(): TrayStatusSnapshot {
    return { activeRuns: this.activeRuns, pendingApprovals: this.pendingApprovals };
  }
  update(next: TrayStatusSnapshot): boolean {
    const runs = sanitizeCount(next.activeRuns);
    const approvals = sanitizeCount(next.pendingApprovals);
    if (runs === this.activeRuns && approvals === this.pendingApprovals) return false;
    this.activeRuns = runs;
    this.pendingApprovals = approvals;
    return true;
  }
  formatSummaryLine(): string {
    return `${formatPlural(this.activeRuns, "active run", "active runs")} · ${formatPlural(this.pendingApprovals, "pending approval", "pending approvals")}`;
  }
  formatBadgeTitle(): string {
    if (this.activeRuns === 0 && this.pendingApprovals === 0) return "";
    if (this.activeRuns > 0 && this.pendingApprovals > 0)
      return ` ${this.activeRuns} · !${this.pendingApprovals}`;
    if (this.pendingApprovals > 0) return ` !${this.pendingApprovals}`;
    return ` ${this.activeRuns}`;
  }
  formatTooltip(): string {
    return `Solir — ${this.formatSummaryLine()}`;
  }
  buildMenuDescriptor(): readonly TrayMenuDescriptorItem[] {
    let approvalsLabel = "Open Approvals";
    if (this.pendingApprovals > 0) approvalsLabel = `Open Approvals (${this.pendingApprovals})`;
    return [
      { id: "summary", label: this.formatSummaryLine(), enabled: false },
      { id: "sep-status", type: "separator" },
      { id: "open-solir", label: "Open Solir", enabled: true },
      { id: "toggle-overlay", label: "Toggle Mini Overlay", accelerator: MINI_OVERLAY_SHORTCUT },
      { id: "open-approvals", label: approvalsLabel, enabled: true },
      { id: "sep-quit", type: "separator" },
      { id: "quit", label: "Quit Solir", enabled: true },
    ];
  }
}

export class SolirTrayController {
  private readonly model = new TrayStatusModel();
  private tray: Tray | null = null;
  constructor(private readonly options: SolirTrayControllerOptions) {}
  mount(): boolean {
    if (this.tray !== null) return true;
    if (!shouldMountTray(this.options.env ?? process.env)) return false;
    const icon = nativeImage.createFromDataURL(SOLIR_TRAY_ICON_DATA_URL);
    if (process.platform === "darwin") icon.setTemplateImage(true);
    this.tray = new Tray(icon);
    this.refreshTray();
    return true;
  }
  updateStatus(snapshot: TrayStatusSnapshot): void {
    if (this.model.update(snapshot) && this.tray !== null) this.refreshTray();
  }
  dispose(): void {
    const current = this.tray;
    this.tray = null;
    if (current !== null && !current.isDestroyed()) current.destroy();
  }
  private refreshTray(): void {
    if (this.tray === null || this.tray.isDestroyed()) return;
    this.tray.setToolTip(this.model.formatTooltip());
    if (process.platform === "darwin") this.tray.setTitle(this.model.formatBadgeTitle());
    const actions: Readonly<Record<string, () => void>> = {
      "open-solir": this.options.onOpenSolir,
      "toggle-overlay": this.options.onToggleOverlay,
      "open-approvals": this.options.onOpenApprovals,
      quit: this.options.onQuit,
    };
    const toItem = (item: TrayMenuDescriptorItem): MenuItemConstructorOptions => {
      if (item.type === "separator") return { type: "separator" };
      const click = actions[item.id];
      return {
        label: item.label ?? "",
        accelerator: item.accelerator,
        enabled: item.enabled !== false,
        click,
      };
    };
    this.tray.setContextMenu(Menu.buildFromTemplate(this.model.buildMenuDescriptor().map(toItem)));
  }
}
