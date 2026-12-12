import type { JsonObject, JsonValue } from "../types/json";

export const A2UI_PROTOCOL_VERSION = "1.0";
export const A2UI_BASIC_CATALOG_ID =
  "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

export type A2uiBasicComponentKind =
  | "Column"
  | "Row"
  | "List"
  | "Card"
  | "Tabs"
  | "Modal"
  | "Divider"
  | "Text"
  | "Image"
  | "Icon"
  | "Video"
  | "AudioPlayer"
  | "Button"
  | "TextField"
  | "CheckBox"
  | "ChoicePicker"
  | "Slider"
  | "DateTimeInput";

export interface A2uiComponentNode {
  readonly id: string;
  readonly component: string;
  readonly catalogId?: string;
  readonly props: JsonObject;
}

export interface A2uiActionEventDef {
  readonly name: string;
  readonly userMessage?: unknown;
  readonly context?: JsonObject;
}

export interface A2uiActionDef {
  readonly event?: A2uiActionEventDef;
}

export interface A2uiCreateSurfacePayload {
  readonly surfaceId: string;
  readonly catalogId?: string;
  readonly sendDataModel?: boolean;
  readonly components?: readonly JsonObject[];
  readonly dataModel?: JsonObject;
}

export interface A2uiUpdateComponentsPayload {
  readonly surfaceId: string;
  readonly components: readonly JsonObject[];
}

export interface A2uiUpdateDataModelPayload {
  readonly surfaceId: string;
  readonly path?: string;
  readonly value?: JsonValue;
}

export interface A2uiDeleteSurfacePayload {
  readonly surfaceId: string;
}

export type A2uiMessage =
  | { readonly version: "1.0"; readonly createSurface: A2uiCreateSurfacePayload }
  | { readonly version: "1.0"; readonly updateComponents: A2uiUpdateComponentsPayload }
  | { readonly version: "1.0"; readonly updateDataModel: A2uiUpdateDataModelPayload }
  | { readonly version: "1.0"; readonly deleteSurface: A2uiDeleteSurfacePayload };

export interface A2uiSurfaceSnapshot {
  readonly surfaceId: string;
  readonly catalogId: string;
  readonly deleted: boolean;
  readonly componentsById: Readonly<Record<string, A2uiComponentNode>>;
  readonly dataModel: JsonObject;
}

export interface A2uiSurfaceViewState {
  readonly snapshot: A2uiSurfaceSnapshot | null;
  readonly loading: boolean;
  readonly submitting: boolean;
  readonly lastSubmittedAction: string | null;
  readonly error: string | null;
}

export type A2uiBlobReader = (sessionId: string, sha256: string) => Promise<Uint8Array>;
