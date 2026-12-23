import { findMatches, type SearchFlags } from "./findMatches";

export default function runSearch(event: MessageEvent<{ text: string; options: SearchFlags }>) {
  const { text, options } = event.data;
  event.ports[0]?.postMessage(findMatches(text, options), []);
  event.ports[0]?.close();
}

self.addEventListener("message", runSearch);
