import type { CodePoint, NavigationAction, NavigationSetting } from "../types/navigation";
import type {
  CodeLocation,
  CodeNavigationResponse,
  NavigationSettingsResponse,
  TerminalSource,
} from "@solir/protocol";
type ReferenceRange = Pick<
  CodeLocation,
  "path" | "line" | "character" | "endLine" | "endCharacter"
>;

export interface NavigationTrail {
  readonly reference?: { readonly current: ReferenceRange; readonly next: ReferenceRange };
  readonly back: readonly CodePoint[];
  readonly forward: readonly CodePoint[];
}

export interface NavigationQuery {
  readonly id: string;
  readonly origin: CodePoint;
  readonly action: NavigationAction;
  readonly reply?: CodeNavigationResponse;
  readonly refresh?: "pending" | "failed";
  readonly error?: string;
}

export interface CodeNavigationState {
  readonly settings?: NavigationSettingsResponse;
  readonly saving?: NavigationSetting;
  readonly settingsError?: NavigationSetting;
  readonly response?: Pick<
    CodeNavigationResponse,
    "status" | "language" | "capabilities" | "progress" | "server"
  >;
  readonly query?: NavigationQuery;
  readonly trails: ReadonlyMap<string, NavigationTrail>;
}

export interface SourceList {
  readonly roots: readonly TerminalSource[];
  readonly available: readonly TerminalSource[];
  readonly generation: bigint;
  readonly status: "loading" | "ready" | "failed";
}
