import { SOLIR_I18N_RESOURCES, type I18nInstance, type SolirResources } from "@solir/i18n";
import { StatusCode, type RpcError } from "@solir/protocol";

export const CLEF_ERROR_DOMAIN = "clef.solir.ai";

export type RpcErrorInput = Partial<
  Pick<RpcError, "code" | "reason" | "domain" | "i18nKey" | "detail" | "metadata" | "retryAfterMs">
>;

const EMPTY_RPC_ERROR: RpcErrorInput = {};

function resolveRpcErrorFields(raw: RpcErrorInput = EMPTY_RPC_ERROR): Required<RpcErrorInput> {
  return {
    code: raw.code ?? StatusCode.UNKNOWN,
    reason: raw.reason ?? "",
    domain: raw.domain ?? "",
    i18nKey: raw.i18nKey ?? "",
    detail: raw.detail ?? "",
    metadata: Object.freeze({ ...raw.metadata }),
    retryAfterMs: raw.retryAfterMs ?? 0n,
  };
}

export class ClefRpcError extends Error {
  readonly code: StatusCode;
  readonly reason: string;
  readonly domain: string;
  readonly i18nKey: string;
  readonly detail: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly retryAfterMs: bigint;

  constructor(raw?: RpcErrorInput) {
    const fields = resolveRpcErrorFields(raw);
    super(fields.detail || fields.reason || "Clef RPC failed");
    this.name = "ClefRpcError";
    this.code = fields.code;
    this.reason = fields.reason;
    this.domain = fields.domain;
    this.i18nKey = fields.i18nKey;
    this.detail = fields.detail;
    this.metadata = fields.metadata;
    this.retryAfterMs = fields.retryAfterMs;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isClefRpcError(err: unknown): err is ClefRpcError {
  return err instanceof ClefRpcError;
}

const RETRYABLE_CLEF_STATUS: Readonly<Record<StatusCode, boolean>> = {
  [StatusCode.OK]: false,
  [StatusCode.CANCELLED]: false,
  [StatusCode.UNKNOWN]: false,
  [StatusCode.INVALID_ARGUMENT]: false,
  [StatusCode.DEADLINE_EXCEEDED]: true,
  [StatusCode.NOT_FOUND]: false,
  [StatusCode.ALREADY_EXISTS]: false,
  [StatusCode.PERMISSION_DENIED]: false,
  [StatusCode.RESOURCE_EXHAUSTED]: true,
  [StatusCode.FAILED_PRECONDITION]: false,
  [StatusCode.ABORTED]: true,
  [StatusCode.OUT_OF_RANGE]: false,
  [StatusCode.UNIMPLEMENTED]: false,
  [StatusCode.INTERNAL]: false,
  [StatusCode.UNAVAILABLE]: true,
  [StatusCode.DATA_LOSS]: false,
  [StatusCode.UNAUTHENTICATED]: false,
};

export function isRetryableClefStatus(code: StatusCode): boolean {
  return RETRYABLE_CLEF_STATUS[code] ?? false;
}

function splitCodesKey(rawKey: string): { bareKey: string; fullKey: string } {
  if (rawKey.startsWith("codes:")) {
    return { bareKey: rawKey.slice("codes:".length), fullKey: rawKey };
  }
  return { bareKey: rawKey, fullKey: `codes:${rawKey}` };
}

function isKnownCodesKey(key: string): key is keyof SolirResources["codes"] {
  return Object.prototype.hasOwnProperty.call(SOLIR_I18N_RESOURCES["en-US"].codes, key);
}

export function createCodesTranslator(i18n: I18nInstance): (key: string) => string {
  return (key: string): string => {
    const { bareKey } = splitCodesKey(key);
    if (isKnownCodesKey(bareKey)) {
      return i18n.t(`codes:${bareKey}`);
    }
    const dynamic = i18n.getResource(i18n.language, "codes", bareKey);
    if (typeof dynamic === "string" && dynamic.length > 0) {
      return dynamic;
    }
    return "";
  };
}

function resolveI18nErrorText(i18nKey: string, t: (key: string) => string): string | null {
  const trimmed = i18nKey.trim();
  if (!trimmed) return null;
  const { bareKey, fullKey } = splitCodesKey(trimmed);
  const translated = t(fullKey);
  if (!translated || translated === fullKey || translated === bareKey) {
    return null;
  }
  return translated;
}

export function formatErrorForToast(
  err: unknown,
  t: (key: string) => string,
  fallback: string
): string {
  if (isClefRpcError(err)) {
    const localized = resolveI18nErrorText(err.i18nKey, t);
    if (localized) return localized;
    return err.detail || err.reason || fallback;
  }
  if (err instanceof Error) {
    return err.message || fallback;
  }
  return fallback;
}

export function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(String(err));
}
