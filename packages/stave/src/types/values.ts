export const maximumPort = 65_535;

declare const NonEmptyTrimmedBrand: unique symbol;
export type NonEmptyTrimmedString = string & { readonly [NonEmptyTrimmedBrand]: true };

declare const NonBlankBrand: unique symbol;
export type NonBlankString = string & { readonly [NonBlankBrand]: true };

export type ChatSend = {
  readonly kind: "chat.send";
  readonly verifyScriptSha256?: string;
  readonly coordinationRevision?: string;
  readonly isolated?: boolean;
  readonly sessionId: NonEmptyTrimmedString | "";
  readonly prompt: NonEmptyTrimmedString;
  readonly cli: NonEmptyTrimmedString;
  readonly model?: NonEmptyTrimmedString;
  readonly effort?: NonEmptyTrimmedString;
  readonly attachments?: readonly string[];
  readonly mountedSkills?: readonly string[];
  readonly mountedMcps?: readonly string[];
  readonly idempotencyKey: NonEmptyTrimmedString;
};
export function parseNonEmptyTrimmed(raw: string): NonEmptyTrimmedString | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed as NonEmptyTrimmedString;
}

export function parseOptionalNonEmptyTrimmed(
  raw: string | undefined
): NonEmptyTrimmedString | undefined {
  if (raw === undefined) return undefined;
  return parseNonEmptyTrimmed(raw) ?? undefined;
}

export function parseNonBlank(raw: string): NonBlankString | null {
  if (!raw.trim()) return null;
  return raw as NonBlankString;
}
