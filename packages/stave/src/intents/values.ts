declare const NonEmptyTrimmedBrand: unique symbol;
export type NonEmptyTrimmedString = string & { readonly [NonEmptyTrimmedBrand]: true };

declare const NonBlankBrand: unique symbol;
export type NonBlankString = string & { readonly [NonBlankBrand]: true };

export type ChatSend = {
  readonly kind: "chat.send";
  readonly verifyScriptSha256?: string;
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
