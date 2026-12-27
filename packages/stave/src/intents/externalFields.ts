import { parseLocalePreference, type LocalePreference } from "@solir/i18n";

export type RawIntentObject = Record<string, unknown>;

export function failExternalField(kind: string, field: string): never {
  throw new Error(`L0 intent parse error (${kind}): invalid field "${field}"`);
}

export function reqStr(obj: RawIntentObject, field: string, kind: string): string {
  const v = obj[field];
  if (typeof v !== "string") failExternalField(kind, field);
  return v;
}

export function optStr(obj: RawIntentObject, field: string, kind: string): string | undefined {
  const v = obj[field];
  if (v === undefined) return undefined;
  if (typeof v !== "string") failExternalField(kind, field);
  return v;
}

export function reqNullableStr(obj: RawIntentObject, field: string, kind: string): string | null {
  const v = obj[field];
  if (v === null) return null;
  if (typeof v !== "string") failExternalField(kind, field);
  return v;
}

export function reqBool(obj: RawIntentObject, field: string, kind: string): boolean {
  const v = obj[field];
  if (typeof v !== "boolean") failExternalField(kind, field);
  return v;
}

export function optBool(obj: RawIntentObject, field: string, kind: string): boolean | undefined {
  const v = obj[field];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") failExternalField(kind, field);
  return v;
}

export function reqStrArray(obj: RawIntentObject, field: string, kind: string): readonly string[] {
  const v = obj[field];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) failExternalField(kind, field);
  return v;
}

export function reqOneOf<T extends string>(
  obj: RawIntentObject,
  field: string,
  allowed: readonly T[]
): T {
  const v = obj[field];
  if (typeof v === "string" && (allowed as readonly string[]).includes(v)) {
    return v as T;
  }
  failExternalField(String(obj.kind), field);
}

export function optOneOf<T extends string>(
  obj: RawIntentObject,
  field: string,
  allowed: readonly T[]
): T | undefined {
  const v = obj[field];
  if (v === undefined) return undefined;
  if (typeof v === "string" && (allowed as readonly string[]).includes(v)) {
    return v as T;
  }
  failExternalField(String(obj.kind), field);
}

export function reqLocalePref(obj: RawIntentObject): LocalePreference {
  const v = obj.preference;
  if (typeof v !== "string") failExternalField("ui.setLocale", "preference");
  const parsed = parseLocalePreference(v);
  if (parsed !== v) failExternalField("ui.setLocale", "preference");
  return parsed;
}

export function reqNum(obj: RawIntentObject, field: string, kind: string): number {
  const value = obj[field];
  if (typeof value !== "number" || !Number.isFinite(value)) failExternalField(kind, field);
  return value;
}

export function optNum(obj: RawIntentObject, field: string, kind: string): number | undefined {
  if (obj[field] === undefined) return undefined;
  return reqNum(obj, field, kind);
}

export function optStrArray(
  obj: RawIntentObject,
  field: string,
  kind: string
): readonly string[] | undefined {
  if (obj[field] === undefined) return undefined;
  return reqStrArray(obj, field, kind);
}
