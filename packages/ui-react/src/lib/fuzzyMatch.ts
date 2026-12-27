const maximumFuzzyScore = 58;

const WORD_BOUNDARY_RE = /[\s/._:-]/;

function normalizeSearchText(value: string): string {
  return value.trim().normalize("NFC").toLowerCase().normalize("NFC").replace(/\\/g, "/");
}

function isWordBoundary(target: string, index: number): boolean {
  if (index <= 0) return true;
  return WORD_BOUNDARY_RE.test(target[index - 1] ?? "");
}

function scoreSubsequence(token: string, target: string): number {
  let qi = 0;
  let score = 0;
  let prevIdx = -2;
  for (let ti = 0; ti < target.length && qi < token.length; ti += 1) {
    if (target[ti] !== token[qi]) continue;
    score += 4;
    if (ti === prevIdx + 1) score += 6;
    if (isWordBoundary(target, ti)) score += 5;
    prevIdx = ti;
    qi += 1;
  }
  if (qi < token.length) return 0;
  return Math.min(maximumFuzzyScore, 12 + score);
}

export function scoreFuzzyToken(rawToken: string, rawTarget: string): number {
  const token = normalizeSearchText(rawToken);
  const target = normalizeSearchText(rawTarget);
  if (!token || !target) return 0;
  if (target === token) return 120;
  if (target.startsWith(token)) return 96;
  const subIdx = target.indexOf(token);
  if (subIdx < 0) return scoreSubsequence(token, target);
  for (let idx = subIdx; idx >= 0; idx = target.indexOf(token, idx + 1)) {
    if (isWordBoundary(target, idx)) return 82;
  }
  return 66;
}

function bestFieldScore(token: string, fields: readonly string[]): number {
  let best = 0;
  for (let i = 0; i < fields.length; i += 1) {
    const raw = fields[i] ?? "";
    const base = scoreFuzzyToken(token, raw);
    if (base <= 0) continue;
    let weighted = base;
    if (i === 0) weighted += 18;
    if (weighted > best) best = weighted;
  }
  return best;
}

export function scoreFuzzyFields(query: string, fields: readonly string[]): number {
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 1;
  let total = 0;
  for (const token of tokens) {
    const tokenScore = bestFieldScore(token, fields);
    if (tokenScore <= 0) return 0;
    total += tokenScore;
  }
  return total;
}
