import { expect, it } from "vite-plus/test";
import { browserNotes } from "../lib/browserNotes";

it("shows numbered browser comments without losing multiline notes or extra instructions", () => {
  const body =
    "Browser UI Annotations (2):\n\n1. Page: https://example.org/\n   Element: <button> `#send`\n   Note: Move\nup\n\n2. Page: https://example.org/\n   Element: <p> `p`\n   Note: Keep\n\nCheck both";
  expect(browserNotes(body)).toEqual(["Move\nup", "Keep\n\nCheck both"]);
  expect(browserNotes(body.replace("(2)", "(3)"))).toBeUndefined();
  expect(browserNotes("Plain text\n   Note: unchanged")).toBeUndefined();
});
