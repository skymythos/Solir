import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CodeLocationSchema, CodeNavigationResponseSchema, create } from "@solir/protocol";
import { Choices, focusResult, moveFocus } from "../components/workbench/LocationChoices";
import { CodeLocations } from "../components/workbench/CodeLocations";
import type { FileViewer } from "../components/workbench/useFileViewer";
import { initialChoice } from "../components/workbench/useLocationResults";
import { SettingsSidebarNav } from "../components/settings/SettingsSidebarNav";
import { languageForFile } from "../components/settings/languages";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

function row(index: number, path: string) {
  return {
    index,
    location: create(CodeLocationSchema, {
      path,
      line: index,
      character: 4,
      endLine: index,
      endCharacter: 9,
      previewStartCharacter: 2,
      preview: "📁Total(items)",
    }),
  };
}

describe("Code navigation results", () => {
  it("limits the server controls and search results to local desktops", () => {
    const setup = {
      section: "appearance",
      archivedCount: 0,
      onSearchChange: vi.fn(),
      onSelectSection: vi.fn(),
    } as const;
    const view = render(<SettingsSidebarNav {...setup} desktop={false} searchQuery="" />);
    expect(screen.queryByText("codeNav.title")).toBeNull();
    view.rerender(<SettingsSidebarNav {...setup} desktop={false} searchQuery="lsp" />);
    expect(screen.queryByText("codeNav.title")).toBeNull();
    view.rerender(<SettingsSidebarNav {...setup} desktop searchQuery="lsp" />);
    expect(screen.getAllByText("codeNav.title").length).toBeGreaterThan(0);
  });
  it("lists prediction settings only when a compatible agent is available", () => {
    const setup = {
      section: "appearance",
      archivedCount: 0,
      onSearchChange: vi.fn(),
      onSelectSection: vi.fn(),
      desktop: true,
      searchQuery: "prediction",
    } as const;
    const view = render(<SettingsSidebarNav {...setup} />);
    expect(screen.queryByText("settings.predictions")).toBeNull();
    view.rerender(<SettingsSidebarNav {...setup} predictions />);
    expect(screen.getByText("settings.predictions")).toBeTruthy();
  });
  it("labels source languages consistently for alternate extensions", () => {
    expect(languageForFile("one/header.HPP")).toBe("cpp");
    expect(languageForFile("tsx/app.tsx")).toBe("typescript");
    expect(languageForFile("data.go/readme")).toBeUndefined();
  });
  it("keeps server order, qualifies duplicate file names and clamps arrow navigation", () => {
    const select = vi.fn();
    const { container } = render(
      <div role="toolbar" tabIndex={-1} ref={focusResult} onKeyDown={moveFocus}>
        <Choices
          choose={select}
          rows={[row(5, "ui/report.go"), row(8, "lib/summary.go"), row(20, "lib/report.go")]}
        />
      </div>
    );
    expect(screen.getByTitle("ui/report.go").textContent).toBe("ui/report.go");
    expect(screen.getByTitle("lib/summary.go").textContent).toBe("summary.go");
    const [first, next, last] = screen.getAllByRole("button");
    expect(document.activeElement).toBe(first);
    expect(container.querySelector("mark")?.textContent).toBe("Total");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(next);
    fireEvent.click(document.activeElement!);
    expect(select).toHaveBeenCalledWith(8);
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(last);
  });
});

function referenceQuery(count: number, line: number) {
  const locations = Array.from({ length: count }, (_, i) => {
    let usage = "call";
    if (i === 0) usage = "declaration";
    return { ...row(i, "report.go").location, usage };
  });
  return {
    id: "reference",
    action: "references",
    origin: { line, character: 6, revision: "v1", path: "report.go" },
    reply: create(CodeNavigationResponseSchema, { locations, status: "ready" }),
  } as const;
}

function picker(count: number, line: number) {
  const query = referenceQuery(count, line);
  const dispatch = vi.fn();
  const m = {
    navigation: { query, dismiss: vi.fn(), request: vi.fn() },
    tools: { current: null },
    dispatch,
  } as unknown as FileViewer;
  const view = render(<CodeLocations m={m} />);
  return { dispatch, query, m, ...view };
}

const active = () => document.activeElement?.getAttribute("data-location-result");
const size = () => document.querySelectorAll("[data-location-result]").length;

describe("Reference navigation", () => {
  it("starts after the current word and advances consistently when the server reorders results", () => {
    const query = referenceQuery(4, 1);
    const rows = query.reply.locations;
    expect(initialChoice(query)).toBe(2);
    expect(initialChoice(referenceQuery(4, 3))).toBe(0);
    expect(
      initialChoice(query, {
        back: [],
        forward: [],
        reference: { current: rows[1]!, next: rows[3]! },
      })
    ).toBe(3);
  });
  it("uses Tab for reference types, then Down to reach the visible row", () => {
    const { dispatch } = picker(3, 0);
    expect(active()).toBe("1");
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "codeNav.call" }));
    expect(document.querySelectorAll("[data-location-result]")).toHaveLength(2);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(active()).toBe("1");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(active()).toBe("2");
    fireEvent.click(document.activeElement!);
    expect(dispatch).toHaveBeenCalledWith({
      kind: "navigation.choose",
      requestId: "reference",
      index: 2,
    });
  });
  it("anchors a long result page on the next usage and expands in both directions", () => {
    picker(203, 99);
    expect(document.activeElement?.getAttribute("data-location-result")).toBe("100");
    expect(size()).toBe(100);
    fireEvent.click(screen.getByText("codeNav.previous"));
    expect(size()).toBe(200);
    fireEvent.click(screen.getByText("codeNav.more"));
    expect(size()).toBe(203);
  });
  it("labels document highlights separately and can retry a project search", () => {
    const { query, m, rerender } = picker(2, 0);
    expect(screen.queryByText("codeNav.fileReferences")).toBeNull();
    Object.assign(query.reply, { incomplete: true, detail: "document" });
    rerender(<CodeLocations m={m} />);
    expect(screen.getByText("codeNav.fileReferences")).toBeTruthy();
    expect(screen.queryByText("codeNav.partial")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "codeNav.refresh" }));
    expect(m.navigation.request).toHaveBeenCalledWith("references", query.origin);
  });
  it("keeps the old preview visible and shows a retry button if refresh fails", () => {
    const { query, m, rerender } = picker(2, 0);
    const pending = {
      ...m,
      navigation: { ...m.navigation, query: { ...query, refresh: "pending" as const } },
    };
    rerender(<CodeLocations m={pending} />);
    expect(size()).toBe(2);
    expect(screen.getByText("files.loading")).toBeTruthy();
    const failed = {
      ...m,
      navigation: { ...m.navigation, query: { ...query, refresh: "failed" as const } },
    };
    rerender(<CodeLocations m={failed} />);
    expect(size()).toBe(2);
    expect(screen.getByText("codeNav.refreshFailed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "codeNav.refresh" }));
    expect(m.navigation.request).toHaveBeenCalledWith("references", query.origin);
  });
  it("can refresh an empty list without inventing filter tabs", () => {
    const { m, query } = picker(0, 0);
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "codeNav.refresh" }));
    expect(m.navigation.request).toHaveBeenCalledWith("references", query.origin);
  });
});
