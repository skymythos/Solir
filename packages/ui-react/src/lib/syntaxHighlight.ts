import { css } from "@codemirror/lang-css";
import { go } from "@codemirror/lang-go";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import {
  LanguageSupport,
  StreamLanguage,
  syntaxHighlighting,
  type StreamParser,
} from "@codemirror/language";
import { c, cpp, csharp, java, kotlin } from "@codemirror/legacy-modes/mode/clike";
import { diff } from "@codemirror/legacy-modes/mode/diff";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { standardSQL } from "@codemirror/legacy-modes/mode/sql";
import { swift } from "@codemirror/legacy-modes/mode/swift";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { yaml } from "@codemirror/legacy-modes/mode/yaml";
import { classHighlighter, highlightCode } from "@lezer/highlight";

const highlightLimit = 65536;

export interface SyntaxToken {
  readonly text: string;
  readonly className: string;
}

function stream(parser: StreamParser<unknown>) {
  return new LanguageSupport(StreamLanguage.define(parser));
}

const modes: readonly [string, () => LanguageSupport][] = [
  ["js mjs cjs javascript", javascript],
  ["jsx", () => javascript({ jsx: true })],
  ["ts mts cts typescript", () => javascript({ typescript: true })],
  ["tsx", () => javascript({ typescript: true, jsx: true })],
  ["json", json],
  ["md mdx markdown", markdown],
  ["py python", python],
  ["rs rust", rust],
  ["go", go],
  ["html htm", html],
  ["css scss", css],
  ["swift", () => stream(swift)],
  ["bash sh zsh shell shellscript bashrc zshrc", () => stream(shell)],
  ["yaml yml", () => stream(yaml)],
  ["sql", () => stream(standardSQL)],
  ["toml", () => stream(toml)],
  ["dockerfile", () => stream(dockerFile)],
  ["diff patch", () => stream(diff)],
  ["c h", () => stream(c)],
  ["cpp cc cxx hpp c++", () => stream(cpp)],
  ["cs csharp c#", () => stream(csharp)],
  ["java", () => stream(java)],
  ["kt kts kotlin", () => stream(kotlin)],
  ["ruby rb", () => stream(ruby)],
];

const languages = new Map(
  modes.flatMap(([aliases, load]) => aliases.split(" ").map((alias) => [alias, load] as const))
);

export function codeLanguage(pathOrName: string) {
  const file = pathOrName.toLowerCase().split(/[\\/]/).pop() ?? "";
  const name = file.slice(file.lastIndexOf(".") + 1);
  return languages.get(name)?.();
}

export const solirSyntaxHighlight = syntaxHighlighting(classHighlighter);

export function tokenizeCode(code: string, lang: string): readonly (readonly SyntaxToken[])[] {
  const parser = codeLanguage(lang)?.language.parser;
  if (!parser || code.length > highlightLimit)
    return code.split("\n").map((text) => [{ text, className: "" }]);
  let line: SyntaxToken[] = [];
  const rows = [line];
  highlightCode(
    code,
    parser.parse(code),
    classHighlighter,
    (text, className) => line.push({ text, className }),
    () => {
      line = [];
      rows.push(line);
    }
  );
  return rows;
}
