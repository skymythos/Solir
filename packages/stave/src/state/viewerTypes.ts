export type ViewerState =
  | { readonly status: "builtin"; readonly handler: "" }
  | { readonly status: "loading"; readonly handler: string }
  | { readonly status: "failed"; readonly handler: string; readonly reason: string }
  | { readonly status: "ask"; readonly handler: string; readonly receipt: string }
  | {
      readonly status: "ready";
      readonly handler: string;
      readonly format: string;
      readonly content: string;
    };

export interface FileHandler {
  readonly key: string;
  readonly title: string;
  readonly plugin: string;
  readonly extension: string;
}
