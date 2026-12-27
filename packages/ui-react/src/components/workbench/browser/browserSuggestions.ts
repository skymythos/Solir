import { webScheme, bookmarkUrl, normalizeBrowserUrl, type Library } from "@solir/stave";
import { browserUrl } from "../../../lib/newTabHelpers";

const firstPrintableAscii = 32;
const suggestionCount = 8;

export type Suggestion = {
  kind: "link" | "search" | "saved" | "recent";
  name: string;
  url: string;
};

export function displayAddress(url: string) {
  if (url === "about:blank") return "";
  try {
    const { host, protocol, pathname, search, hash } = new URL(url);
    if (!host) return url;
    let address = host;
    if (protocol === webScheme.http) address = "http://" + host;
    if (pathname !== "/") address += pathname;
    return address + search + hash;
  } catch {
    return url;
  }
}

function typedAddress(text: string): Suggestion | undefined {
  const address = browserUrl(text);
  if (text === "about:blank" || address)
    return { kind: "link", name: text, url: normalizeBrowserUrl(text) ?? text };
  if (
    /^(?:[a-z][\w+.-]*:|[./~\\]|[^/\s@]+@)/i.test(text) ||
    /[/\\]/.test(text) ||
    [...text].some((char) => char.charCodeAt(0) < firstPrintableAscii)
  )
    return;
  return {
    kind: "search",
    name: text,
    url: "https://www.google.com/search?q=" + encodeURIComponent(text),
  };
}

export function browserSuggestions(
  value: string,
  library: Library,
  includeHistory: boolean
): Suggestion[] {
  const text = value.trim();
  if (!text) return [];
  const first = typedAddress(text);
  if (!first) return [];
  const items: Suggestion[] = [first];
  const seen = new Set([bookmarkUrl(first.url) ?? first.url]);
  const term = text.toLocaleLowerCase();
  function add(kind: "saved" | "recent", name: string, url: string | null) {
    if (!url || seen.has(url) || items.length >= suggestionCount) return;
    if (!(name + " " + url).toLocaleLowerCase().includes(term)) return;
    seen.add(url);
    items.push({ kind, name, url });
  }
  for (const entry of library.entries) add("saved", entry.name, entry.url);
  if (includeHistory) for (const visit of library.history) add("recent", visit.name, visit.url);
  return items;
}

export type AddressPreview = {
  readonly url: string;
  readonly value: string;
  readonly start: number;
};

export function inlinePreview(
  draft: string,
  items: readonly Suggestion[]
): AddressPreview | undefined {
  if (!draft || draft !== draft.trim()) return;
  for (const { kind, url } of items) {
    if (kind !== "recent" && kind !== "saved") continue;
    if (/[?#]/.test(url)) continue;
    let value = url;
    if (!/^https?:\/\//i.test(draft)) value = displayAddress(url);
    if (value.length <= draft.length) continue;
    if (!value.toLowerCase().startsWith(draft.toLowerCase())) continue;
    return { url, value: draft + value.slice(draft.length), start: draft.length };
  }
}

export function keyboardPreview(draft: string, item: Suggestion): AddressPreview {
  const { url, kind } = item;
  if (kind === "link" || kind === "search") return { url, value: draft, start: draft.length };
  let start = 0;
  if (url.toLowerCase().startsWith(draft.toLowerCase())) start = draft.length;
  return { url, value: url, start };
}
