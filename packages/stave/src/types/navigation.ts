export type NavigationAction =
  | "definition"
  | "references"
  | "typeDefinition"
  | "implementation"
  | "status"
  | "prepare";
export type NavigationSetting =
  | "list"
  | "discover"
  | "project"
  | "global"
  | "language"
  | "register"
  | "remove";

export interface CodePoint {
  readonly path: string;
  readonly revision: string;
  readonly line: number;
  readonly character: number;
}
