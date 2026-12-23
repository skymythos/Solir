import type { MessageKey, TranslateFn } from "../../i18n";

export const languages = [
  { id: "c", label: "codeNav.lang.c", extensions: ["c", "h"], programs: ["clangd"] },
  {
    id: "cpp",
    label: "codeNav.lang.cpp",
    extensions: ["cpp", "cc", "cxx", "hpp", "hh", "hxx"],
    programs: ["clangd"],
  },
  { id: "go", label: "codeNav.lang.go", extensions: ["go"], programs: ["gopls"] },
  { id: "java", label: "codeNav.lang.java", extensions: ["java"], programs: ["jdtls"] },
  {
    id: "javascript",
    label: "codeNav.lang.javascript",
    extensions: ["js", "jsx", "mjs", "cjs"],
    programs: ["typescript-language-server", "vtsls", "tsgo"],
  },
  {
    id: "kotlin",
    label: "codeNav.lang.kotlin",
    extensions: ["kt", "kts"],
    programs: ["kotlin-language-server", "kotlin-lsp"],
  },
  { id: "latex", label: "codeNav.lang.latex", extensions: ["tex", "bib"], programs: ["texlab"] },
  {
    id: "python",
    label: "codeNav.lang.python",
    extensions: ["py", "pyi", "pyw"],
    programs: ["pyright-langserver", "basedpyright-langserver", "pylsp", "ty"],
  },
  { id: "rust", label: "codeNav.lang.rust", extensions: ["rs"], programs: ["rust-analyzer"] },
  { id: "swift", label: "codeNav.lang.swift", extensions: ["swift"], programs: ["sourcekit-lsp"] },
  {
    id: "typescript",
    label: "codeNav.lang.typescript",
    extensions: ["ts", "tsx", "mts", "cts"],
    programs: ["typescript-language-server", "vtsls", "tsgo"],
  },
] satisfies readonly { id: string; label: MessageKey; extensions: string[]; programs: string[] }[];

export function languageName(t: TranslateFn, id: string) {
  const label = languages.find((lang) => lang.id === id)?.label;
  if (label) return t(label);
  return id;
}

export function languageForFile(path: string) {
  const ext = path.split(".").at(-1)?.toLowerCase();
  if (!ext || !path.includes(".")) return;
  return languages.find((lang) => lang.extensions.includes(ext))?.id;
}
