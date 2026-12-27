import type { Plugin, Rolldown } from "vite-plus";

export function splitMermaidParser(): Plugin {
  const engine = [
    "__name",
    "createDefaultCoreModule",
    "createDefaultSharedCoreModule",
    "inject",
    "EmptyFileSystem",
    "AbstractAstReflection",
    "loadGrammarFromJson",
    "DefaultValueConverter",
    "DefaultTokenBuilder",
  ].join(",");
  return {
    name: "mermaid-parser-modules",
    transform(code, id) {
      if (!id.includes("/@mermaid-js/parser/dist/chunks/")) return;
      const boundary = code.indexOf("// src/language/generated/ast.ts");
      if (boundary < 0) return;
      if (id.endsWith("?langium")) return code.slice(0, boundary) + `export {${engine}};`;
      return (
        `import {${engine}} from "./${id.split("/").at(-1)}?langium";\n` + code.slice(boundary)
      );
    },
  };
}

export const canvasChunk: NonNullable<Rolldown.OutputOptions["manualChunks"]> = (
  id,
  { getModuleInfo }
) => {
  if (id.endsWith("?langium")) return "langium";
  if (id.includes("/node_modules/pdfjs-dist/")) return "pdfjs";
  if (id.includes("commonjsHelpers")) return "commonjs";
  if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react";
  if (/\/node_modules\/(@radix-ui|@floating-ui|lucide-react|tailwind-merge)\//.test(id))
    return "controls";
  if (id.includes("/node_modules/@bufbuild/") || id.includes("/packages/protocol/"))
    return "protocol";
  if (id.includes("/packages/stave/")) return "stave";
  if (id.includes("/packages/i18n/") || id.includes("/node_modules/i18next/")) return "locales";
  if (
    /\/node_modules\/(@codemirror\/(view|state|language)|@lezer\/(common|highlight|lr))\//.test(id)
  )
    return "editor";
  if (/\/node_modules\/(d3-[^/]+|dompurify|marked|roughjs|khroma|es-toolkit)\//.test(id))
    return "drawing";
  if (
    id.includes("/mermaid/dist/chunks/") &&
    getModuleInfo(id)?.exports?.includes("getThemeVariables")
  )
    return "mermaid-config";
  if (
    /\/(ComposerDock|StreamBlockRow|SidebarContent|SendReview|ProjectTasksOverviewPanel)\.tsx$/.test(
      id
    )
  )
    return "chat";
};
