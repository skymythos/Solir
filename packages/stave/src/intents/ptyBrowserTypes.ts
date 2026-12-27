import type { PtyProfileName } from "@solir/protocol";
import type { BrowserBoundsRect, BrowserPartitionMode } from "../types/browser";
import type { JsonObject } from "../types/json";

export type PtyAppIntent =
  | ({
      readonly kind: "pty.sources";
      readonly action: "refresh" | "list" | "add" | "remove";
      readonly sourceId?: string;
      readonly folder?: string;
    } & JsonObject)
  | ({ readonly kind: "pty.list"; readonly projectId?: string } & JsonObject)
  | ({
      readonly kind: "pty.spawn";
      readonly sourceKey?: string;
      readonly replaceSessionId?: string;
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
      readonly kind: "browser.adjustAnnotation";
      readonly id: string;
      readonly style: import("../types/browserStyle").BrowserStyle;
      readonly adjusting: boolean;
    } & JsonObject)
  | ({
      readonly kind: "browser.manage";
      readonly tabId: string;
      readonly command: import("@solir/native-spec").BrowserControl;
    } & JsonObject)
  | ({ readonly kind: "browser.deviceDefault"; readonly enabled: boolean } & JsonObject)
  | ({
      readonly kind: "browser.pageAction";
      readonly tabId: string;
      readonly command: import("../types/browserActions").BrowserPageAction;
    } & JsonObject)
  | ({
      readonly kind: "browser.library";
      readonly edit: import("../types/bookmarks").LibraryEdit;
    } & JsonObject)
  | ({
      readonly kind: "browser.openTab";
      readonly tabId?: string;
      readonly url: string;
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
  | ({ readonly kind: "browser.toggleDevTools"; readonly tabId?: string } & JsonObject)
  | ({ readonly kind: "browser.setBounds"; readonly bounds: BrowserBoundsRect } & JsonObject)
  | ({
      readonly kind: "browser.setModalVisible";
      readonly owner?: string;
      readonly visible: boolean;
    } & JsonObject)
  | ({
      readonly kind: "browser.setAgentActive";
      readonly tabId?: string;
      readonly active: boolean;
      readonly allowedHosts?: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "browser.setAnnotationMode";
      readonly tabId?: string;
      readonly enabled: boolean;
    } & JsonObject)
  | ({
      readonly kind: "browser.updateAnnotationComment";
      readonly id: string;
      readonly comment: string;
      readonly cancel?: boolean;
      readonly draft?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "browser.removeAnnotation";
      readonly id: string;
    } & JsonObject)
  | ({ readonly kind: "browser.clearAnnotations" } & JsonObject)
  | ({
      readonly kind: "browser.submitAnnotationsBatch";
      readonly extraPrompt?: string;
    } & JsonObject)
  | ({
      readonly kind: "browser.setCookieDialogOpen";
      readonly open: boolean;
    } & JsonObject)
  | ({
      readonly kind: "browser.importJsonCookies";
      readonly rawPayload: string;
      readonly domainFilter?: string;
    } & JsonObject)
  | ({ readonly kind: "browser.clearCookies" } & JsonObject);
