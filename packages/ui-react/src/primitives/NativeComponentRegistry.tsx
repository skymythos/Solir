import { createContext, useCallback, useContext, type ReactNode } from "react";
import type { NativeComponentId, NativeComponentRegistry } from "@solir/native-spec";

const NativeRegistryContext = createContext<NativeComponentRegistry | undefined>(undefined);

export function NativeRegistryProvider({
  registry,
  children,
}: {
  registry?: NativeComponentRegistry;
  children: ReactNode;
}) {
  const inherited = useContext(NativeRegistryContext);
  return (
    <NativeRegistryContext.Provider value={registry ?? inherited}>
      {children}
    </NativeRegistryContext.Provider>
  );
}

export function useNativeComponentRegistered(id: NativeComponentId): boolean {
  return useContext(NativeRegistryContext)?.registeredIds.has(id) ?? false;
}

function watchSlot(registry: NativeComponentRegistry, id: NativeComponentId, el: HTMLElement) {
  const measure = () => {
    const rect = el.getBoundingClientRect();
    registry.setSlot(id, {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    });
  };
  measure();
  let observer: ResizeObserver | undefined;
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(measure);
    observer.observe(el);
  }
  window.addEventListener("resize", measure);
  return () => {
    observer?.disconnect();
    window.removeEventListener("resize", measure);
    registry.setSlot(id, null);
  };
}

export function NativeComponentSlot({
  id,
  mode = "region",
  className,
  fallback,
}: {
  id: NativeComponentId;
  mode?: "region" | "inline";
  className?: string;
  fallback: ReactNode;
}) {
  const registry = useContext(NativeRegistryContext);
  const attach = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el || !registry) return;
      return watchSlot(registry, id, el);
    },
    [id, registry]
  );
  if (!registry?.registeredIds.has(id)) return <>{fallback}</>;
  if (mode === "region") return null;
  return <div data-solir-native-slot={id} className={className} ref={attach} />;
}
