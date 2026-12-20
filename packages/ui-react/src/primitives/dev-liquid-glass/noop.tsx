// Production/Native-Host zero-overhead stub.
// In production builds (`--mode embed`), Vite aliases `@solir/dev-liquid-glass` here so the
// WebGL2 optical shader engine (`bilalgursen/liquid-glass`) is 100% tree-shaken (0 KB).
import type { ReactNode } from "react";

export type GlassOptics = Record<string, unknown>;

export function GlassLayer(_props: Record<string, unknown>): ReactNode {
  return null;
}

export function GlassLens(_props: { value?: string }): ReactNode {
  return null;
}

export function GlassCard({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string;
}): ReactNode {
  return <div className={className}>{children}</div>;
}
