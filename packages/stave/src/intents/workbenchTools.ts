import type { JsonObject } from "../types/json";
import type { NavigationAction, NavigationSetting } from "../state/codeNavigation";

export type WorkbenchToolIntent = (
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
