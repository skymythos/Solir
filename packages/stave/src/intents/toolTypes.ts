import type { JsonObject } from "../types/json";
import type { ToolOptions, ReviewDirection } from "../types/toolOptions";

export type ToolAppIntent =
  | ({
      readonly kind: "tool.adjust";
      readonly tabId: string;
      readonly viewKey: string;
      readonly options: ToolOptions;
    } & JsonObject)
  | ({
      readonly kind: "review.media";
      readonly path: string;
    } & JsonObject)
  | ({
      readonly kind: "review.context";
      readonly path: string;
      readonly gap: number;
      readonly direction: ReviewDirection;
    } & JsonObject)
  | ({
      readonly kind: "review.compose";
      readonly target?: import("../types/toolOptions").ReviewAnchor | null;
      readonly comment: string;
    } & JsonObject)
  | ({
      readonly kind: "files.search";
      readonly viewKey: string;
      readonly id: string;
      readonly query: string;
      readonly directory: string;
      readonly fileMask: string;
    } & JsonObject)
  | ({
      readonly kind: "files.endSearch";
      readonly id: string;
      readonly remember?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "files.browse";
      readonly target?: "mention";
      readonly directory?: string;
      readonly filter?: string;
    } & JsonObject)
  | ({ readonly kind: "file.saveCopy"; readonly path: string } & JsonObject)
  | ({ readonly kind: "review.read" } & JsonObject)
  | ({ readonly kind: "file.attribution" } & JsonObject);
