import type { JsonObject } from "./json";
import type { NavigationAction, NavigationSetting } from "./navigation";
import type { CoordinationOverrides } from "./workbench";

export type CoordinationIntent = (
  | { readonly kind: "project.coordinationRefresh"; readonly projectId: string }
  | {
      readonly kind: "project.coordinationMode";
      readonly projectId: string;
      readonly expectedRevision: string;
      readonly mode: "automatic" | "manual" | "inherit";
    }
  | {
      readonly kind: "project.coordinationSave";
      readonly projectId: string;
      readonly expectedRevision: string;
      readonly overrides: CoordinationOverrides;
    }
  | {
      readonly kind: "project.coordinationResolve";
      readonly projectId: string;
      readonly inspectionId: string;
      readonly confirmedStopped: boolean;
    }
) &
  JsonObject;

export type WorkbenchToolIntent = (
  | CoordinationIntent
  | {
      readonly kind: "viewer.switch";
      readonly requestId: string;
      readonly action: "inspect" | "builtin" | "open";
      readonly handler?: string;
      readonly grant?: "once" | "always";
    }
  | {
      readonly kind: "navigation.settings";
      readonly action: NavigationSetting;
      readonly projectId?: string;
      readonly language?: string;
      readonly path?: string;
      readonly enabled?: boolean;
      readonly serverKey?: string;
    }
  | {
      readonly kind: "navigation.query";
      readonly action: NavigationAction;
      readonly line: number;
      readonly character: number;
    }
  | { readonly kind: "navigation.choose"; readonly requestId: string; readonly index: number }
  | { readonly kind: "navigation.dismiss" }
  | {
      readonly kind: "navigation.history";
      readonly direction: "back" | "forward";
      readonly line: number;
      readonly character: number;
    }
) &
  JsonObject;
