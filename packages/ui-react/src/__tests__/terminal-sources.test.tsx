import { describe, it, expect, vi, afterEach } from "vite-plus/test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { create, TerminalSourceSchema } from "@solir/protocol";
import { TerminalPrompt } from "../components/workbench/TerminalPrompt";
import { promptChoice } from "../primitives/terminalKeys";
import type { TerminalModel } from "../components/workbench/useTerminalSurface";
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

afterEach(cleanup);

const roots = ["docs", "service"].map((name) =>
  create(TerminalSourceSchema, { name, cwd: "/copies/" + name, key: name })
);

describe("Terminal source prompt", () => {
  it("reserves unmodified Alt number keys for known positions", () => {
    const init = { altKey: true, code: "Digit2" };
    expect(promptChoice(new KeyboardEvent("keydown", init), roots)).toBe(roots[1]);
    for (const flags of [
      { ctrlKey: true },
      { shiftKey: true },
      { metaKey: true },
      { isComposing: true },
      { repeat: true },
      { code: "Digit0" },
      { code: "Digit3" },
      { altKey: false },
    ])
      expect(
        promptChoice(new KeyboardEvent("keydown", { ...init, ...flags }), roots)
      ).toBeUndefined();
  });
  it("labels active paths, distinguishes duplicate folders and avoids stealing focus", () => {
    const first = roots[0]!;
    const other = create(TerminalSourceSchema, {
      name: first.name,
      detail: "Review",
      cwd: "/copies/review",
    });
    const openSource = vi.fn();
    const m = {
      roots: [first, other],
      hint: true,
      opening: false,
      find: { open: false },
      terminal: { failed: false },
      session: { cwd: first.cwd },
      openSource,
    } as unknown as TerminalModel;
    const { rerender } = render(<TerminalPrompt m={m} />);
    expect(screen.getByTitle(first.cwd).getAttribute("aria-current")).toBe("location");
    expect(screen.getByTitle(other.cwd).textContent).toContain("Review");
    expect(fireEvent.mouseDown(screen.getByTitle(other.cwd))).toBe(false);
    fireEvent.click(screen.getByTitle(other.cwd));
    expect(openSource).toHaveBeenCalledWith(other);
    rerender(<TerminalPrompt m={{ ...m, hint: false }} />);
    expect(screen.queryByRole("group")).toBeNull();
  });
});
