const threadPattern =
  /^solir:\/\/thread\/([a-z0-9_-][a-z0-9_.-]{0,254})(?:#([a-z0-9_.:%-]{1,1024}))?$/iu;

export function parseThreadLink(href: string) {
  const match = threadPattern.exec(href);
  if (!match || !match[1] || match[1].includes("..")) return null;
  const sessionId = match[1];
  if (!match[2]) return { sessionId };
  try {
    const blockId = decodeURIComponent(match[2]);
    if (!/^[A-Za-z0-9_:.-]{1,384}$/u.test(blockId) || blockId.includes("..")) return null;
    return { sessionId, blockId };
  } catch {
    return null;
  }
}

export function threadLink(sessionId: string, blockId?: string) {
  const base = "solir://thread/" + encodeURIComponent(sessionId);
  if (blockId) return base + "#" + encodeURIComponent(blockId);
  return base;
}
