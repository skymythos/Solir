export type SitePermission =
  | "browse"
  | "download"
  | "upload"
  | "camera"
  | "microphone"
  | "tools"
  | "debug";
export type SiteDecision = "allow" | "ask" | "block";
export type BrowserControl =
  | {
      readonly kind:
        | "inspect"
        | "chooseDirectory"
        | "revealDirectory"
        | "clearFinished"
        | "addExtension"
        | "extensionStore";
    }
  | { readonly kind: "askLocation"; readonly enabled: boolean }
  | {
      readonly kind: "setPermission";
      readonly origin: string;
      readonly permission: SitePermission;
      readonly value: SiteDecision | "inherit";
    }
  | { readonly kind: "removeSite"; readonly origin: string }
  | {
      readonly kind: "transfer";
      readonly id: string;
      readonly action: "cancel" | "pause" | "resume" | "reveal" | "remove";
    }
  | {
      readonly kind: "extension";
      readonly id: string;
      readonly action: "enable" | "disable" | "pin" | "unpin" | "run" | "remove";
    };
export type DownloadItem = {
  readonly id: string;
  readonly site: string;
  readonly time: number;
  readonly name: string;
  readonly received: number;
  readonly total: number;
  readonly pausable: boolean;
  readonly status: "choosing" | "running" | "paused" | "cancelled" | "failed" | "complete";
};
export type WebExtensionItem = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly publisher: string;
  readonly permissions: readonly string[];
  readonly enabled: boolean;
  readonly pinned: boolean;
  readonly loaded: boolean;
};
export type SiteOverrides = Readonly<Partial<Record<SitePermission, SiteDecision>>>;
export type BrowserProfile = {
  readonly revision: number;
  readonly directory: string;
  readonly askLocation: boolean;
  readonly defaults: Readonly<Record<SitePermission, SiteDecision>>;
  readonly sites: Readonly<Record<string, SiteOverrides>>;
  readonly downloads: readonly DownloadItem[];
  readonly extensions: readonly WebExtensionItem[];
  readonly extensionBusy: boolean;
};
