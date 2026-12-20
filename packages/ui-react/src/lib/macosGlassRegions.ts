import type { NativeDesktopModules } from "@solir/native-spec";

export function attachSidebarGlass(
  el: HTMLElement | null,
  setRegions: NativeDesktopModules["setGlassRegions"]
) {
  if (!el || !setRegions) return;
  let previous = "";
  const sync = () => {
    const rect = el.getBoundingClientRect();
    const x = Math.round(rect.x);
    const y = Math.round(rect.y);
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    const key = `${x},${y},${width},${height}`;
    if (previous === key) return;
    previous = key;
    if (width <= 0 || height <= 0) return setRegions([]);
    setRegions([{ id: "sidebar", x, y, width, height, cornerRadius: 0 }]);
  };
  sync();
  const observer = new ResizeObserver(sync);
  observer.observe(el);
  window.addEventListener("resize", sync, { passive: true });
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", sync);
    setRegions([]);
  };
}
