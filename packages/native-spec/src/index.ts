import type { GlassRegionRect, BrowserSlotBridge, DesktopDelightBridge } from "./desktop";

const mediumViewport = 768;
const wideViewport = 1180;

export type * from "./desktop";
export * from "./browserSlot";
export type * from "./browserProfile";

export type ViewportClass = "compact" | "medium" | "wide";

export interface Capabilities {
  readonly supportsNativeLiquidGlass: boolean;
  readonly supportsLocalPty: boolean;
  readonly supportsFilePicker: boolean;
  readonly supportsP2PDirect: boolean;
  readonly supportsSystemKeychain: boolean;
  readonly prefersReducedTransparency: boolean;
  readonly prefersReducedMotion: boolean;
  readonly viewportClass: ViewportClass;
}

export interface CacheModule {
  get(handle: string): Promise<ArrayBuffer | null>;
  put(handle: string, bytes: ArrayBuffer): Promise<void>;
  evict(handle: string): Promise<void>;
}

export interface StorageModule {
  getString(key: string): string | null;
  setString(key: string, value: string): void;
  remove(key: string): void;
}

export interface FileModule {
  pickDirectory(): Promise<string | null>;
  saveCopy?(name: string, bytes: Uint8Array): Promise<boolean>;
  openInHost(path: string, app?: string): Promise<void>;
}

export interface ComputerUseHostStatus {
  readonly available: boolean;
  readonly running: boolean;
  readonly accessibilityGranted: boolean;
  readonly screenRecordingGranted: boolean;
  readonly requiresPermissions: boolean;
  readonly attribution: "host" | "unavailable";
  readonly binaryPath: string;
  readonly permissionMode: "standard";
  readonly error?: string;
}

export function unavailableComputerUseHost(requiresPermissions = false): ComputerUseHostStatus {
  return {
    available: false,
    running: false,
    accessibilityGranted: false,
    screenRecordingGranted: false,
    requiresPermissions,
    attribution: "unavailable",
    binaryPath: "",
    permissionMode: "standard",
  };
}

export function computerUseAccess(host: ComputerUseHostStatus) {
  if (!host.available || host.error) return "unavailable";
  if (host.requiresPermissions && (!host.accessibilityGranted || !host.screenRecordingGranted))
    return "permissionsRequired";
  return "allowed";
}

export interface ComputerUseModule {
  status(): Promise<ComputerUseHostStatus>;
  setEnabled(enabled: boolean): Promise<ComputerUseHostStatus>;
  requestPermissions(): Promise<ComputerUseHostStatus>;
}

export interface SecureStorageModule {
  hasKey(key: string): Promise<boolean>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
}

export type ThemePreference = "system" | "light" | "dark";

export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  if (raw === "light" || raw === "dark" || raw === "system") {
    return raw;
  }
  return "system";
}

export interface HostUIModule {
  setColorScheme(pref: ThemePreference): void;
  copyToClipboard(text: string): Promise<void>;
  notify(title: string, body: string): void;
}

/**
 * Opaque binary frame transport between @solir/stave and solird (INV-03).
 * Native hosts relay raw ArrayBuffer frames over Unix socket / Named Pipe / Iroh PQC / WebSocket
 * with zero business-domain awareness.
 */
export interface LinkModule {
  send(frame: ArrayBuffer): Promise<void>;
  onFrame(cb: (frame: ArrayBuffer) => void, onClosed?: () => void): () => void;
}

export type ApprovalRiskLevel = "high" | "critical";
export type ApprovalGrantScope = "once" | "project" | "deny";

export interface ApprovalPrompt {
  readonly approvalId: string;
  readonly challengeHash: string;
  readonly nonce: string;
  readonly riskLevel: ApprovalRiskLevel;
  readonly textKeyIndex: number;
  readonly textArgs: readonly string[];
  readonly targetResource: string;
  readonly impactScope: string;
  readonly allowRememberForProject: boolean;
  readonly expiresAtUnix: number;
}

export interface ApprovalDecision {
  readonly grantScope: ApprovalGrantScope;
  readonly publicKeyHex: string;
  readonly signatureHex: string;
  readonly actor: string;
  readonly comment?: string;
}

/**
 * Hardware/OS cryptographic trust root (INV-03, INV-09).
 * Renders an isolated native Layer 2 confirmation surface (or TouchID / FaceID / BiometricPrompt)
 * and signs `challengeHash || nonce || grantScope` with the device's Keychain Ed25519 key.
 */
export interface TrustModule {
  publicKey(): Promise<string>;
  authorize(prompt: ApprovalPrompt): Promise<ApprovalDecision>;
}

export interface NativeBaseModules {
  readonly cache: CacheModule;
  readonly storage: StorageModule;
  readonly hostUI: HostUIModule;
  readonly link: LinkModule;
  readonly secureStorage: SecureStorageModule;
  readonly trust: TrustModule;
}

export interface NativeDesktopModules extends Partial<DesktopDelightBridge> {
  readonly setGlassRegions?: (regions: readonly GlassRegionRect[]) => void;
  readonly appFrame?: string;
  readonly browser?: BrowserSlotBridge;
  readonly file?: FileModule;
  readonly computerUse?: ComputerUseModule;
}

export interface NativeModules extends NativeBaseModules {
  readonly desktop: NativeDesktopModules;
}

export const NATIVE_BASE_METHODS = [
  "cache.get",
  "cache.put",
  "cache.evict",
  "storage.getString",
  "storage.setString",
  "storage.remove",
  "hostUI.setColorScheme",
  "hostUI.copyToClipboard",
  "hostUI.notify",
  "link.send",
  "link.onFrame",
  "secureStorage.hasKey",
  "secureStorage.setSecret",
  "secureStorage.deleteSecret",
  "trust.publicKey",
  "trust.authorize",
] as const;

export const NATIVE_DESKTOP_ONLY_METHODS = [
  "file.pickDirectory",
  "file.openInHost",
  "computerUse.status",
  "computerUse.setEnabled",
  "computerUse.requestPermissions",
] as const;

export const NATIVE_SPEC_METHODS = [
  ...NATIVE_BASE_METHODS,
  ...NATIVE_DESKTOP_ONLY_METHODS,
] as const;

export function classifyViewportWidth(widthPx: number): ViewportClass {
  if (widthPx < mediumViewport) {
    return "compact";
  }
  if (widthPx < wideViewport) {
    return "medium";
  }
  return "wide";
}

export * from "./component-registry";
