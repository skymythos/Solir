import { createSolirI18n } from "@solir/i18n";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  DesktopUpdate,
  DesktopUpdateProvider,
  type DesktopUpdateHost,
  type DesktopUpdateStatus,
} from "../components/sidebar/DesktopUpdate";

afterEach(cleanup);

const i18n = createSolirI18n("en-US");
const ready: DesktopUpdateStatus = {
  state: "ready",
  version: "1.2.3",
  notes: ["New themes", "Faster startup", "Stable scroll", "<b>Plain text</b>"],
};

function view(host: DesktopUpdateHost | null) {
  return (
    <I18nextProvider i18n={i18n}>
      <DesktopUpdateProvider value={host}>
        <DesktopUpdate />
      </DesktopUpdateProvider>
    </I18nextProvider>
  );
}

function source(status: DesktopUpdateStatus = ready) {
  return {
    getSnapshot: () => status,
    subscribe: () => () => {},
    retry: vi.fn(async () => {}),
    install: vi.fn(async (_version: string) => {}),
  };
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

it("keeps the entry hidden on other hosts and until verification finishes", () => {
  const { rerender } = render(view(null));
  expect(screen.queryByRole("button")).toBeNull();
  for (const state of ["hidden", "downloading"] as const) {
    rerender(view(source({ ...ready, state })));
    expect(screen.queryByRole("button")).toBeNull();
  }
});

it("leaves a ready update available after Later and Escape without installing", () => {
  const host = source();
  render(view(host));
  click("Update ready v1.2.3");
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  click("Show all changes");
  expect(screen.getByText("<b>Plain text</b>")).toBeTruthy();
  click("Later");
  expect(screen.queryByRole("region")).toBeNull();
  click("Update ready v1.2.3");
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  fireEvent.keyDown(screen.getByRole("button", { name: "Later" }), { key: "Escape" });
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.getByText("v1.2.3")).toBeTruthy();
  const trigger = screen.getByRole("button", { name: "Update ready v1.2.3" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  expect(host.install).not.toHaveBeenCalled();
});

it("requires a fresh review when the host changes the offered version", () => {
  const first = source();
  const next = source({ ...ready, version: "1.2.4" });
  const { rerender } = render(view(first));
  click("Update ready v1.2.3");
  rerender(view(next));
  expect(screen.queryByRole("region")).toBeNull();
  click("Update ready v1.2.4");
  click("Restart and update");
  expect(next.install).toHaveBeenCalledExactlyOnceWith("1.2.4");
  expect(first.install).not.toHaveBeenCalled();
  expect(screen.queryByText("Restart and update")).toBeNull();
});

it("allows recovery after a refused install and never sends a duplicate while pending", async () => {
  const host = source();
  host.install.mockRejectedValueOnce(new Error("busy"));
  render(view(host));
  click("Update ready v1.2.3");
  click("Restart and update");
  expect(await screen.findByRole("alert")).toBeTruthy();
  click("Restart and update");
  fireEvent.click(within(screen.getByRole("region")).getByText("Updating…"));
  expect(host.install).toHaveBeenCalledTimes(2);
});

it("keeps the release notes mounted when native installation starts and then fails", async () => {
  const host = source();
  let refuse: (() => void) | undefined;
  host.install.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        refuse = () => reject(new Error("installation failed"));
      })
  );
  const { rerender } = render(view(host));
  click("Update ready v1.2.3");
  click("Restart and update");
  rerender(view(source({ ...ready, state: "installing" })));
  expect(screen.getByRole("region")).toBeTruthy();
  rerender(view(host));
  await act(async () => refuse?.());
  expect(await screen.findByRole("alert")).toBeTruthy();
});

it("retries a failed download without authorizing installation", async () => {
  const host = source({ ...ready, state: "error" });
  render(view(host));
  await act(async () => click("Retry update"));
  expect(host.retry).toHaveBeenCalledOnce();
  expect(host.install).not.toHaveBeenCalled();
});
