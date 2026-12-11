import type { PtyProfileName } from "@solir/protocol";
import type { BrowserBoundsRect, BrowserPartitionMode } from "../state/store";
import type { JsonObject } from "../types/json";

export type PtyAppIntent =
  | ({ readonly kind: "pty.list"; readonly projectId?: string } & JsonObject)
  | ({
      readonly kind: "pty.spawn";
      readonly profile?: PtyProfileName;
      readonly projectId?: string;
      readonly cwd?: string;
      readonly cols?: number;
      readonly rows?: number;
      readonly shell?: string;
    } & JsonObject)
  | ({
      readonly kind: "pty.resize";
      readonly sessionId: string;
      readonly cols: number;
      readonly rows: number;
    } & JsonObject)
  | ({ readonly kind: "pty.kill"; readonly sessionId: string } & JsonObject)
  | ({ readonly kind: "pty.select"; readonly sessionId: string | null } & JsonObject)
  | ({
      readonly kind: "pty.writeStdin";
      readonly sessionId: string;
      readonly data: string;
    } & JsonObject);

export type BrowserAppIntent =
  | ({
      readonly kind: "browser.openTab";
      readonly tabId?: string;
      readonly url?: string;
      readonly mode?: BrowserPartitionMode;
      readonly bounds?: BrowserBoundsRect;
      readonly allowedHosts?: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "browser.activateTab";
      readonly tabId: string;
      readonly bounds?: BrowserBoundsRect;
    } & JsonObject)
  | ({ readonly kind: "browser.closeTab"; readonly tabId: string } & JsonObject)
  | ({
      readonly kind: "browser.navigate";
      readonly tabId?: string;
      readonly url: string;
      readonly actor?: "user" | "agent";
      readonly allowedHosts?: readonly string[];
    } & JsonObject)
  | ({ readonly kind: "browser.goBack"; readonly tabId?: string } & JsonObject)
  | ({ readonly kind: "browser.goForward"; readonly tabId?: string } & JsonObject)
  | ({ readonly kind: "browser.reload"; readonly tabId?: string } & JsonObject)
  | ({ readonly kind: "browser.setBounds"; readonly bounds: BrowserBoundsRect } & JsonObject)
  | ({ readonly kind: "browser.setModalVisible"; readonly visible: boolean } & JsonObject)
  | ({
      readonly kind: "browser.setAgentActive";
      readonly tabId?: string;
      readonly active: boolean;
      readonly allowedHosts?: readonly string[];
    } & JsonObject);
