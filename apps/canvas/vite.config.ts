import path from "node:path";
import { defineConfig, type PluginOption, type Rolldown, type Alias } from "vite-plus";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { canvasChunk, splitMermaidParser } from "./chunks";

export default defineConfig(({ command, mode }) => {
  const isEmbed = mode === "embed";
  const isDemo = mode === "demo";
  const enableDevPreview = command === "serve" || isDemo;

  let devGlassEntry = path.resolve(
    __dirname,
    "../../packages/ui-react/src/primitives/dev-liquid-glass/noop.tsx"
  );
  let devHostEntry = path.resolve(__dirname, "src/bootstrap/devNativeModulesNoop.ts");
  if (enableDevPreview) {
    devGlassEntry = path.resolve(
      __dirname,
      "../../packages/ui-react/src/primitives/dev-liquid-glass/index.ts"
    );
    devHostEntry = path.resolve(__dirname, "src/bootstrap/devNativeModules.ts");
  }

  let outDir = "dist";
  if (isDemo) {
    outDir = path.resolve(__dirname, "../../dist/preview");
  }

  const plugins: PluginOption[] = [
    react({
      babel: {
        plugins: [["babel-plugin-react-compiler", {}]],
      },
    }),
    tailwindcss(),
  ];
  if (isDemo) {
    plugins.push(viteSingleFile());
  }

  const alias: Alias[] = [
    { find: "@solir/dev-liquid-glass", replacement: devGlassEntry },
    { find: "@solir/dev-host-modules", replacement: devHostEntry },
  ];
  const rolldownOptions: Rolldown.RolldownOptions = {};
  if (command === "build" && !isDemo) {
    rolldownOptions.output = { manualChunks: canvasChunk };
    plugins.push(splitMermaidParser());
    alias.push(
      {
        find: "elkjs/lib/elk.bundled.js",
        replacement: path.resolve(__dirname, "src/elkLayout.ts"),
      },
      { find: /^pdfjs-dist$/, replacement: "pdfjs-dist/build/pdf.min.mjs" }
    );
  }
  return {
    resolve: { alias },
    plugins,
    server: {
      port: 5173,
    },
    build: {
      rolldownOptions,
      outDir,
      emptyOutDir: true,
      sourcemap: !isEmbed && !isDemo,
    },
  };
});
