import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@solir/dev-liquid-glass": path.resolve(
        __dirname,
        "packages/ui-react/src/primitives/dev-liquid-glass/noop.tsx"
      ),
      "@solir/dev-host-modules": path.resolve(
        __dirname,
        "apps/canvas/src/bootstrap/devNativeModulesNoop.ts"
      ),
    },
  },
  test: {
    environment: "jsdom",
    include: [
      "packages/**/*.test.{ts,tsx}",
      "apps/**/*.test.{ts,tsx}",
    ],
    globals: false,
  },
});
