export const browserLimits = {
  urlChars: 4096,
  bookmarkChars: 256,
  requestChars: 64,
  queryChars: 1024,
  minimumZoom: 0.25,
  maximumZoom: 4,
  cssPixels: 4096,
  styleText: 256,
  annotationChars: 4000,
} as const;
export const webScheme = { https: "https:", http: "http:" } as const;

export type BrowserPartitionMode = "user" | "sandbox_preview";
export type { BrowserBoundsRect } from "@solir/native-spec";

export function isWebScheme(scheme: string) {
  return scheme === webScheme.http || scheme === webScheme.https;
}
