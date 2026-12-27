import { describe, expect, it } from "vite-plus/test";
import { viewPosition } from "../primitives/viewPosition";

describe("view positions", () => {
  it("isolates windows and sessions, including a reader at the very top", () => {
    const windowA = {};
    const windowB = {};
    viewPosition(windowA, "one").chat = 0;
    viewPosition(windowA, "two").chat = 300;
    viewPosition(windowB, "one").chat = 450;
    expect(viewPosition(windowA, "one").chat).toBe(0);
    expect(viewPosition(windowA, "two").chat).toBe(300);
    expect(viewPosition(windowB, "one").chat).toBe(450);
  });

  it("bounds retained offsets and refreshes recently revisited views", () => {
    const owner = {};
    for (let i = 0; i < 64; i++) viewPosition(owner, String(i)).chat = i;
    expect(viewPosition(owner, "0").chat).toBe(0);
    viewPosition(owner, "new").chat = 45;
    expect(viewPosition(owner, "1").chat).toBeUndefined();
    expect(viewPosition(owner, "0").chat).toBe(0);
  });
});
