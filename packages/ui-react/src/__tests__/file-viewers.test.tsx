import { afterEach, describe, it, vi, expect } from "vite-plus/test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ViewerTree } from "../components/workbench/ViewerTree";
import { ViewerTable } from "../components/workbench/ViewerTable";
import { ExtensionViewer } from "../components/workbench/ExtensionViewer";
import type { FileExtensions } from "../components/workbench/useFileExtensions";
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

afterEach(cleanup);

describe("Extension viewer", () => {
  it("renders a selectable path with three distinct actions", () => {
    const viewer = { status: "ask", handler: "data", receipt: "receipt" } as const;
    const selected = { plugin: "Data", title: "Tree", extension: ".json", key: "data" };
    const model: FileExtensions = {
      view: viewer,
      available: true,
      enabled: true,
      selected,
      handlers: [selected],
      allow: vi.fn(),
      builtin: vi.fn(),
      choose: vi.fn(),
      attach: vi.fn(),
    };
    const path = "/copies/" + "very-long-folder/".repeat(8) + "document.json";
    render(<ExtensionViewer viewer={viewer} model={model} path={path} />);
    expect(screen.getByText(path)).toBeTruthy();
    fireEvent.click(screen.getByText("extension.always"));
    fireEvent.click(screen.getByText("extension.once"));
    fireEvent.click(screen.getByText("extension.fallback"));
    expect(model.allow).toHaveBeenNthCalledWith(1, "always");
    expect(model.allow).toHaveBeenNthCalledWith(2, "once");
    expect(model.builtin).toHaveBeenCalledOnce();
  });
  it("does not run embedded markup or coerce duplicate keys and large literals", () => {
    const text = '<a href="link">Hello, } \n ]</a>';
    const value =
      '{"a":9007199254740994001,"a":1e+400,"b:c, ] ":[' + JSON.stringify(text) + ",{}]}";
    const { container } = render(<ViewerTree content={value} />);
    expect(screen.getByText("9007199254740994001")).toBeTruthy();
    expect(screen.getByText("1e+400")).toBeTruthy();
    expect(container.textContent).not.toContain("Hello");
    fireEvent.click(screen.getByRole("button", { name: /b:c/ }));
    expect(container.textContent).toContain(JSON.stringify(text));
    expect(container.querySelector("a")).toBeNull();
  });
  it("expands bounded batches for large arrays", () => {
    const content = JSON.stringify(Array.from({ length: 112 }, (_, i) => "row-" + i));
    render(<ViewerTree content={content} />);
    expect(screen.queryByText(/row-110/)).toBeNull();
    fireEvent.click(screen.getByText("extension.more"));
    expect(screen.getByText(/row-110/)).toBeTruthy();
  });
  it("sorts numeric columns and resets pagination on a filter", () => {
    const content = JSON.stringify([
      ["Number", "Name"],
      ...Array.from({ length: 70 }, (_, i) => [String(i), "Tea,\n" + i]),
    ]);
    const { container } = render(<ViewerTable content={content} />);
    fireEvent.click(screen.getByText("Number"));
    fireEvent.click(screen.getByText("Number"));
    expect(container.querySelector("tbody td")?.textContent).toBe("69");
    fireEvent.click(screen.getByLabelText("extension.next"));
    expect(container.querySelector("tbody td")?.textContent).toBe("19");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "55" } });
    expect(container.querySelector("tbody td")?.textContent).toBe("55");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  });
});
