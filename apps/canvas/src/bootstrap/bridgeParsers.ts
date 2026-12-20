// L0 Host Bridge Ingress Parsers — validates untrusted native bridge envelopes,
// trust decisions, and injected window globals ONCE at the canvas bootstrap boundary.
import {
  NATIVE_COMPONENT_IDS,
  type ApprovalDecision,
  type ApprovalGrantScope,
  type ComputerUseHostStatus,
  type NativeComponentId,
} from "@solir/native-spec";
import { NATIVE_I18N_BUNDLED_SEQ } from "@solir/i18n";

export interface ParsedHostI18nMeta {
  readonly locale: string;
  readonly revision: string;
  readonly otaEpoch: number;
  readonly bundledSeq: number;
}

const VALID_COMPONENT_IDS = new Set<string>(NATIVE_COMPONENT_IDS);

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function readNumberField(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return fallback;
}

export function parseOptionalStringField(raw: unknown, field: string): string | null {
  if (!isRecord(raw)) return null;
  const val = raw[field];
  if (typeof val === "string" && val.length > 0) return val;
  return null;
}

export function parseStringField(raw: unknown, field: string): string {
  return parseOptionalStringField(raw, field) ?? "";
}

export function parseBooleanField(raw: unknown, field: string): boolean {
  if (!isRecord(raw)) return false;
  return raw[field] === true;
}

function parseApprovalGrantScope(raw: unknown): ApprovalGrantScope | null {
  if (raw === "once" || raw === "project" || raw === "deny") return raw;
  return null;
}

export function parseApprovalDecision(raw: unknown): ApprovalDecision {
  if (!isRecord(raw)) {
    throw new Error("L0 bridge error: invalid ApprovalDecision payload");
  }
  const grantScope = parseApprovalGrantScope(raw.grantScope);
  if (
    !grantScope ||
    typeof raw.publicKeyHex !== "string" ||
    typeof raw.signatureHex !== "string" ||
    typeof raw.actor !== "string"
  ) {
    throw new Error("L0 bridge error: malformed ApprovalDecision fields");
  }
  if (raw.comment !== undefined && typeof raw.comment !== "string") {
    throw new Error("L0 bridge error: invalid ApprovalDecision comment");
  }
  return {
    grantScope,
    publicKeyHex: raw.publicKeyHex,
    signatureHex: raw.signatureHex,
    actor: raw.actor,
    comment: raw.comment,
  };
}

export function parseRegisteredComponentIds(raw: unknown): Set<NativeComponentId> {
  const out = new Set<NativeComponentId>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (typeof item === "string" && VALID_COMPONENT_IDS.has(item)) {
      out.add(item as NativeComponentId);
    }
  }
  return out;
}

export function parseCachedHostI18nMeta(raw: unknown): ParsedHostI18nMeta | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.locale !== "string" || typeof raw.revision !== "string") return null;
  return {
    locale: raw.locale,
    revision: raw.revision,
    otaEpoch: readNumberField(raw.otaEpoch, 1),
    bundledSeq: readNumberField(raw.bundledSeq, NATIVE_I18N_BUNDLED_SEQ),
  };
}

function readBoolField(raw: Record<string, unknown>, field: string, fallback: boolean): boolean {
  if (typeof raw[field] === "boolean") return raw[field];
  return fallback;
}

export function parseComputerUseHostStatus(raw: unknown): ComputerUseHostStatus {
  if (!isRecord(raw)) {
    return {
      available: false,
      running: false,
      accessibilityGranted: false,
      screenRecordingGranted: false,
      requiresPermissions: false,
      attribution: "unavailable",
      binaryPath: "",
      permissionMode: "standard",
    };
  }
  let attribution: ComputerUseHostStatus["attribution"] = "unavailable";
  if (raw.attribution === "host") {
    attribution = "host";
  }
  return {
    available: readBoolField(raw, "available", false),
    running: readBoolField(raw, "running", false),
    accessibilityGranted: readBoolField(raw, "accessibilityGranted", false),
    screenRecordingGranted: readBoolField(raw, "screenRecordingGranted", false),
    requiresPermissions: readBoolField(raw, "requiresPermissions", false),
    attribution,
    binaryPath: parseStringField(raw, "binaryPath"),
    permissionMode: "standard",
    error: parseOptionalStringField(raw, "error") ?? undefined,
  };
}
