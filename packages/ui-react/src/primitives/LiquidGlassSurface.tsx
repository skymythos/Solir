// White-listed Layer 1 Warm Liquid Glass surface primitive.
// - Dev / Local HTML Demo: renders authentic WebGL2 refractive glass from `bilalgursen/liquid-glass` (MIT).
import type { ReactNode } from "react";
import { GlassLayer, GlassLens, type GlassOptics } from "@solir/dev-liquid-glass";
import { cn } from "../lib/utils";

export interface LiquidGlassSurfaceProps {
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  cornerRadius?: number;
  blur?: number;
  tint?: number;
  live?: boolean;
  interactive?: boolean;
  disabled?: boolean;
}

const WARM_SOLIR_OPTICS: GlassOptics = {
  bendMode: "radial",
  tintColor: "#FCF9F3",
  borderColor: "#E6DFD3",
  borderAlpha: 0.72,
  borderWidth: 1,
  saturation: 1.35,
  refraction: 0.85,
  bendDepth: 0.55,
  bendCurve: 10,
  dispersion: 0.08,
  light: 0.25,
  shadow: 0,
  dark: {
    tintColor: "#1B1916",
    tint: 0.68,
    borderColor: "#FFEED6",
    borderAlpha: 0.18,
    outlineColor: "#000000",
    outlineAlpha: 0.2,
  },
};

function canMountWebGLGlass(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return false;
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-transparency: reduce)").matches
  ) {
    return false;
  }
  return true;
}

export function LiquidGlassSurface({
  children,
  className,
  contentClassName,
  cornerRadius = 22,
  blur = 4,
  tint = 0.74,
  live = false,
  interactive = false,
  disabled = false,
}: LiquidGlassSurfaceProps) {
  const enableDevGlass = !disabled && canMountWebGLGlass();

  return (
    <div
      data-glass-host={enableDevGlass ? "" : undefined}
      data-slot="liquid-glass-surface"
      className={cn("solir-glass-surface relative isolate overflow-hidden", className)}
      style={{ borderRadius: `${cornerRadius}px` }}
    >
      {enableDevGlass ? (
        <GlassLayer
          material="clear"
          tint={tint}
          blur={blur}
          live={live}
          swell={interactive}
          pull={false}
          optics={WARM_SOLIR_OPTICS}
        />
      ) : null}
      <div className={cn("relative z-10", contentClassName)}>{children}</div>
    </div>
  );
}

export function DevGlassTabLens({ value }: { value: string }) {
  if (!canMountWebGLGlass()) return null;
  return <GlassLens value={value} />;
}
