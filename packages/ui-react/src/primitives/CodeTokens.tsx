import { type SyntaxToken, tokenizeCode } from "../lib/syntaxHighlight";

export function CodeTokens({ tokens }: { readonly tokens: readonly SyntaxToken[] }) {
  return tokens.map(({ className, text }, index) => (
    <span key={index} className={className}>
      {text}
    </span>
  ));
}

export default function HighlightedCodeBody({
  lang,
  code,
}: {
  readonly lang: string;
  readonly code: string;
}) {
  const lines = tokenizeCode(code, lang);
  return (
    <code>
      {lines.map((tokens, lineIdx) => {
        const needsBreak = lineIdx < lines.length - 1;
        return (
          <span key={lineIdx}>
            <CodeTokens tokens={tokens} />
            {needsBreak && "\n"}
          </span>
        );
      })}
    </code>
  );
}
