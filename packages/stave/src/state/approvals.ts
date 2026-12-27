import type { ApprovalItem } from "@solir/protocol";

const minimumSignatureLength = 6;

declare const ServerApprovalBrand: unique symbol;
export type ServerApprovedStamp = string & { readonly [ServerApprovalBrand]: true };

export interface AuthoritativeApprovalRecord extends ApprovalItem {
  readonly serverSignature?: ServerApprovedStamp;
  readonly submitting?: boolean;
}

export function mintServerApprovedStamp(signature: string): ServerApprovedStamp {
  if (!signature || signature.trim().length < minimumSignatureLength) {
    throw new Error("INV-09 violation: server signature required to confirm approval");
  }
  return signature as ServerApprovedStamp;
}
