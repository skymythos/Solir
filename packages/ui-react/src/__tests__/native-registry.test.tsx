import { describe, expect, it, vi } from "vite-plus/test";
import { render, cleanup } from "@testing-library/react";
import type { NativeComponentId, NativeComponentRegistry } from "@solir/native-spec";
import { NativeComponentSlot, NativeRegistryProvider } from "../primitives/NativeComponentRegistry";

function makeRegistry(ids: NativeComponentId[]) {
  const setSlot = vi.fn();
  const registry: NativeComponentRegistry = { registeredIds: new Set(ids), setSlot };
  return { registry, setSlot };
}

describe("Stave NativeComponentSlot & Registry", () => {
  it("delegates region slots to native shell when registered, and renders fallback otherwise", () => {
    const { registry } = makeRegistry(["solir.sidebar", "solir.toolbar"]);

    const { queryByText } = render(
      <NativeRegistryProvider registry={registry}>
        <NativeComponentSlot
          id="solir.sidebar"
          mode="region"
          fallback={<div>Web Sidebar Fallback</div>}
        />
        <NativeComponentSlot
          id="solir.security-modal"
          mode="region"
          fallback={<div>Web Approval Fallback</div>}
        />
      </NativeRegistryProvider>
    );

    expect(queryByText("Web Sidebar Fallback")).toBeNull();
    expect(queryByText("Web Approval Fallback")).not.toBeNull();
    cleanup();
  });

  it("mounts and unmounts inline same-layer native slots via React 19 ref cleanup", () => {
    const { registry, setSlot } = makeRegistry(["solir.composer"]);

    const { unmount } = render(
      <NativeRegistryProvider registry={registry}>
        <NativeComponentSlot
          id="solir.composer"
          mode="inline"
          fallback={<div>Web Composer Fallback</div>}
        />
      </NativeRegistryProvider>
    );

    expect(setSlot).toHaveBeenCalledTimes(1);
    expect(setSlot).toHaveBeenCalledWith("solir.composer", { x: 0, y: 0, width: 0, height: 0 });
    unmount();
    expect(setSlot).toHaveBeenLastCalledWith("solir.composer", null);
  });
});
