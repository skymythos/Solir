import assert from "node:assert/strict";
import { test } from "node:test";
import {
  scoreFuzzyFields,
  scoreFuzzyToken,
} from "../packages/ui-react/src/lib/fuzzyMatch.ts";

test("packages/ui-react/src/lib/fuzzyMatch.ts scores equivalent Windows and POSIX paths exactly in both directions", () => {
  assert.equal(scoreFuzzyToken("src\\lib\\main.ts", "src/lib/main.ts"), 120);
  assert.equal(scoreFuzzyToken("src/lib/main.ts", "src\\lib\\main.ts"), 120);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts scores paths with mixed separators exactly in both directions", () => {
  assert.equal(scoreFuzzyToken("src\\lib/main.ts", "src/lib\\main.ts"), 120);
  assert.equal(scoreFuzzyToken("src/lib\\main.ts", "src\\lib/main.ts"), 120);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts scores equivalent path prefixes in both directions", () => {
  assert.equal(scoreFuzzyToken("src\\lib", "src/lib/main.ts"), 96);
  assert.equal(scoreFuzzyToken("src/lib", "src\\lib\\main.ts"), 96);
  assert.equal(scoreFuzzyToken("src\\lib/main", "src/lib\\main.ts"), 96);
  assert.equal(scoreFuzzyToken("src/lib\\main", "src\\lib/main.ts"), 96);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts treats both path separators as word boundaries", () => {
  assert.equal(scoreFuzzyToken("main", "src/lib/main.ts"), 82);
  assert.equal(scoreFuzzyToken("main", "src\\lib\\main.ts"), 82);
  assert.equal(scoreFuzzyToken("lib", "src\\lib/main.ts"), 82);
  assert.equal(scoreFuzzyToken("main", "src/lib\\main.ts"), 82);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts applies the same subsequence boundary weights to both path separators", () => {
  assert.equal(scoreFuzzyToken("slm", "src/lib/main.ts"), 39);
  assert.equal(scoreFuzzyToken("slm", "src\\lib\\main.ts"), 39);
  assert.equal(scoreFuzzyToken("slm", "src\\lib/main.ts"), 39);
  assert.equal(scoreFuzzyToken("slm", "src/lib\\main.ts"), 39);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts scores path substrings at word boundaries regardless of separator direction", () => {
  assert.equal(scoreFuzzyToken("src\\lib", "project/src/lib/main.ts"), 82);
  assert.equal(scoreFuzzyToken("src/lib", "project\\src\\lib\\main.ts"), 82);
  assert.equal(scoreFuzzyToken("src\\lib/main", "project\\src/lib\\main.ts"), 82);
  assert.equal(scoreFuzzyToken("src/lib\\main", "project/src\\lib/main.ts"), 82);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts retains lower scores for path substrings outside word boundaries", () => {
  assert.equal(scoreFuzzyToken("rc\\lib", "project/src/lib/main.ts"), 66);
  assert.equal(scoreFuzzyToken("rc/lib", "project\\src\\lib\\main.ts"), 66);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts matches path tokens across fields with separators in either direction", () => {
  assert.equal(
    scoreFuzzyFields("src\\main.ts docs\\guide.md", ["src/main.ts", "docs/guide.md"]),
    258,
  );
  assert.equal(
    scoreFuzzyFields("src/main.ts docs/guide.md", ["src\\main.ts", "docs\\guide.md"]),
    258,
  );
});

test("packages/ui-react/src/lib/fuzzyMatch.ts matches mixed path separators across fields and preserves boundary weights", () => {
  assert.equal(
    scoreFuzzyFields("src\\lib/main.ts docs/api\\guide.md", [
      "src/lib\\main.ts",
      "docs\\api/guide.md",
    ]),
    258,
  );
  assert.equal(
    scoreFuzzyFields("src/lib\\main.ts docs\\api/guide.md", [
      "project\\src\\lib/main.ts",
      "project/docs/api\\guide.md",
    ]),
    182,
  );
});

test("packages/ui-react/src/lib/fuzzyMatch.ts ranks exact, prefix, boundary, interior, subsequence, and absent matches in descending order", () => {
  const exact = scoreFuzzyToken("src", "src");
  const prefix = scoreFuzzyToken("src", "src-utils");
  const boundary = scoreFuzzyToken("src", "project/src-utils");
  const interior = scoreFuzzyToken("src", "mysrc-utils");
  const subsequence = scoreFuzzyToken("src", "s-r-c");
  const absent = scoreFuzzyToken("src", "docs");

  assert.deepEqual(
    [exact, prefix, boundary, interior, subsequence, absent],
    [120, 96, 82, 66, 39, 0],
  );
  assert.ok(exact > prefix);
  assert.ok(prefix > boundary);
  assert.ok(boundary > interior);
  assert.ok(interior > subsequence);
  assert.ok(subsequence > absent);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts weights subsequence boundaries and consecutive characters and caps the score", () => {
  assert.equal(scoreFuzzyToken("abc", "axbyc"), 29);
  assert.equal(scoreFuzzyToken("abc", "axbc"), 35);
  assert.equal(scoreFuzzyToken("abc", "a-b-c"), 39);
  assert.equal(scoreFuzzyToken("abcdefghi", "a-b-c-d-e-f-g-h-i"), 58);
  assert.equal(scoreFuzzyToken("abc", "acb"), 0);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts adds exactly eighteen points only to a matching primary field", () => {
  assert.equal(scoreFuzzyFields("src", ["src", "other"]), 138);
  assert.equal(scoreFuzzyFields("src", ["other", "src"]), 120);
  assert.equal(scoreFuzzyFields("src", ["other", "another", "src"]), 120);
  assert.equal(scoreFuzzyFields("src", ["src-utils"]), 114);
  assert.equal(scoreFuzzyFields("src", ["other"]), 0);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts selects the highest weighted field score for each token", () => {
  assert.equal(scoreFuzzyFields("src", ["mysrc", "src"]), 120);
  assert.equal(scoreFuzzyFields("src", ["project/src", "src-utils"]), 100);
  assert.equal(scoreFuzzyFields("src", ["src", "src", "src"]), 138);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts matches tokens and fields case-insensitively", () => {
  assert.equal(scoreFuzzyToken("MAIN", "main"), 120);
  assert.equal(scoreFuzzyToken("main", "MAIN"), 120);
  assert.equal(scoreFuzzyToken("MaIn", "MAIN.ts"), 96);
  assert.equal(scoreFuzzyToken("MAIN", "src/Main.ts"), 82);
  assert.equal(scoreFuzzyToken("MAIN", "domain"), 66);
  assert.equal(scoreFuzzyFields("ALPHA beta", ["alpha", "BETA"]), 258);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts assigns exact scores to canonically equivalent Unicode in both directions", () => {
  assert.equal(scoreFuzzyToken("caf\u00e9", "cafe\u0301"), 120);
  assert.equal(scoreFuzzyToken("cafe\u0301", "caf\u00e9"), 120);
  assert.equal(scoreFuzzyToken("r\u00e9sum\u00e9", "re\u0301sume\u0301"), 120);
  assert.equal(scoreFuzzyToken("re\u0301sume\u0301", "r\u00e9sum\u00e9"), 120);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts scores canonically equivalent Unicode prefixes in both directions", () => {
  assert.equal(scoreFuzzyToken("caf\u00e9", "cafe\u0301-menu"), 96);
  assert.equal(scoreFuzzyToken("cafe\u0301", "caf\u00e9-menu"), 96);
  assert.equal(scoreFuzzyToken("r\u00e9sum\u00e9", "re\u0301sume\u0301.pdf"), 96);
  assert.equal(scoreFuzzyToken("re\u0301sume\u0301", "r\u00e9sum\u00e9.pdf"), 96);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts scores canonically equivalent Unicode at word boundaries in both directions", () => {
  assert.equal(scoreFuzzyToken("caf\u00e9", "docs/cafe\u0301-menu"), 82);
  assert.equal(scoreFuzzyToken("cafe\u0301", "docs/caf\u00e9-menu"), 82);
  assert.equal(scoreFuzzyToken("r\u00e9sum\u00e9", "my-re\u0301sume\u0301.pdf"), 82);
  assert.equal(scoreFuzzyToken("re\u0301sume\u0301", "my-r\u00e9sum\u00e9.pdf"), 82);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts scores canonically equivalent Unicode interior and subsequence matches in both directions", () => {
  assert.equal(scoreFuzzyToken("caf\u00e9", "mycafe\u0301"), 66);
  assert.equal(scoreFuzzyToken("cafe\u0301", "mycaf\u00e9"), 66);
  const subsequence = scoreFuzzyToken("caf\u00e9", "c-a-f-\u00e9");
  assert.ok(subsequence > 0);
  assert.ok(subsequence <= 58);
  assert.equal(scoreFuzzyToken("caf\u00e9", "c-a-f-e\u0301"), subsequence);
  assert.equal(scoreFuzzyToken("cafe\u0301", "c-a-f-\u00e9"), subsequence);
  assert.equal(scoreFuzzyToken("cafe\u0301", "c-a-f-e\u0301"), subsequence);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts combines case-insensitive matching with Unicode canonical equivalence", () => {
  assert.equal(scoreFuzzyToken("CAF\u00c9", "cafe\u0301"), 120);
  assert.equal(scoreFuzzyToken("CAFE\u0301", "caf\u00e9"), 120);
  assert.equal(scoreFuzzyToken("caf\u00e9", "CAFE\u0301"), 120);
  assert.equal(scoreFuzzyToken("cafe\u0301", "CAF\u00c9"), 120);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts matches canonically equivalent Unicode across fields in both directions", () => {
  assert.equal(
    scoreFuzzyFields("caf\u00e9 r\u00e9sum\u00e9", ["cafe\u0301", "re\u0301sume\u0301"]),
    258,
  );
  assert.equal(
    scoreFuzzyFields("cafe\u0301 re\u0301sume\u0301", ["caf\u00e9", "r\u00e9sum\u00e9"]),
    258,
  );
  assert.equal(
    scoreFuzzyFields("caf\u00e9 re\u0301sume\u0301", ["cafe\u0301-menu", "docs/r\u00e9sum\u00e9.pdf"]),
    196,
  );
  assert.equal(
    scoreFuzzyFields("cafe\u0301 r\u00e9sum\u00e9", ["caf\u00e9-menu", "docs/re\u0301sume\u0301.pdf"]),
    196,
  );
});

test("packages/ui-react/src/lib/fuzzyMatch.ts preserves diacritics when accented queries target unaccented text", () => {
  assert.equal(scoreFuzzyToken("caf\u00e9", "cafe"), 0);
  assert.equal(scoreFuzzyToken("cafe\u0301", "cafe"), 0);
  assert.equal(scoreFuzzyToken("r\u00e9sum\u00e9", "resume"), 0);
  assert.equal(scoreFuzzyToken("re\u0301sume\u0301", "resume"), 0);
  assert.equal(scoreFuzzyToken("caf\u00e9", "docs/cafe-menu"), 0);
  assert.equal(scoreFuzzyFields("caf\u00e9", ["cafe", "docs/cafe-menu"]), 0);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts preserves diacritics when unaccented queries target accented text", () => {
  const cafeScore = scoreFuzzyToken("cafe", "caf\u00e9");
  const resumeScore = scoreFuzzyToken("resume", "r\u00e9sum\u00e9");
  assert.ok(cafeScore < 120);
  assert.ok(resumeScore < 120);
  assert.equal(scoreFuzzyToken("cafe", "cafe\u0301"), cafeScore);
  assert.equal(scoreFuzzyToken("resume", "re\u0301sume\u0301"), resumeScore);
  assert.equal(scoreFuzzyFields("resume", ["r\u00e9sum\u00e9"]), scoreFuzzyFields("resume", ["re\u0301sume\u0301"]));
  assert.ok(scoreFuzzyFields("resume", ["r\u00e9sum\u00e9", "re\u0301sume\u0301"]) < 138);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts sums the best matches of all query tokens across fields", () => {
  assert.equal(scoreFuzzyFields("alpha beta", ["alpha", "beta"]), 258);
  assert.equal(scoreFuzzyFields("beta alpha", ["alpha", "beta"]), 258);
  assert.equal(scoreFuzzyFields("alpha beta gamma", ["alpha", "beta", "gamma"]), 378);
  assert.equal(scoreFuzzyFields("alpha beta", ["alpha beta"]), 214);
  assert.equal(scoreFuzzyFields("  alpha\t\n beta  ", ["alpha", "beta"]), 258);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts rejects multi-token queries when any token cannot match a field", () => {
  assert.equal(scoreFuzzyFields("alpha missing beta", ["alpha", "beta"]), 0);
  assert.equal(scoreFuzzyFields("missing alpha beta", ["alpha", "beta"]), 0);
  assert.equal(scoreFuzzyFields("alpha beta missing", ["alpha", "beta"]), 0);
  assert.equal(scoreFuzzyFields("src\\main.ts missing", ["src/main.ts", "docs/guide.md"]), 0);
  assert.equal(scoreFuzzyFields("caf\u00e9 r\u00e9sum\u00e9", ["cafe\u0301", "resume"]), 0);
  assert.equal(scoreFuzzyFields("alpha", []), 0);
  assert.equal(scoreFuzzyFields("alpha", ["", " \t\n"]), 0);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts returns one for empty and whitespace-only field queries", () => {
  assert.equal(scoreFuzzyFields("", []), 1);
  assert.equal(scoreFuzzyFields("", ["alpha", "beta"]), 1);
  assert.equal(scoreFuzzyFields(" \t\r\n ", []), 1);
  assert.equal(scoreFuzzyFields(" \t\r\n ", ["alpha", "beta"]), 1);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts returns zero for empty and whitespace-only tokens or targets", () => {
  assert.equal(scoreFuzzyToken("", "alpha"), 0);
  assert.equal(scoreFuzzyToken("alpha", ""), 0);
  assert.equal(scoreFuzzyToken("", ""), 0);
  assert.equal(scoreFuzzyToken(" \t\r\n ", "alpha"), 0);
  assert.equal(scoreFuzzyToken("alpha", " \t\r\n "), 0);
  assert.equal(scoreFuzzyToken(" \t\r\n ", " \t\r\n "), 0);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts prefers later word boundary matches over earlier interior matches", () => {
  assert.equal(scoreFuzzyToken("main", "domain/main.ts"), 82);
  assert.equal(scoreFuzzyToken("main", "domain\\main.ts"), 82);
  assert.equal(scoreFuzzyToken("main", "domain.ts"), 66);
});

test("packages/ui-react/src/lib/fuzzyMatch.ts finds a later word boundary match that overlaps an earlier interior hit", () => {
  assert.equal(scoreFuzzyToken("a-a", "xa-a-a"), 82);
});
