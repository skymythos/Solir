import { CliBrandIcon } from "../../CliBrandIcon";

type ModelBrandId =
  | "claude"
  | "openai"
  | "deepseek"
  | "gemini"
  | "qwen"
  | "grok"
  | "kimi"
  | "minimax"
  | "doubao"
  | "zai"
  | "skymythos"
  | "apigo"
  | "generic";

interface BrandRule {
  readonly brand: ModelBrandId;
  readonly match: (id: string, owner: string) => boolean;
}

const BRAND_RULES: readonly BrandRule[] = [
  { brand: "apigo", match: (id) => id.includes("lyra") || id.startsWith("apigo/") },
  {
    brand: "skymythos",
    match: (id, owner) => id.includes("skymythos") || owner.includes("skymythos"),
  },
  { brand: "claude", match: (id) => id.includes("claude") || id.includes("anthropic") },
  { brand: "deepseek", match: (id) => id.includes("deepseek") },
  {
    brand: "openai",
    match: (id) =>
      id.includes("gpt") ||
      id.includes("codex") ||
      id.includes("openai") ||
      /(?:^|\/)o[134](?:$|[-.])/.test(id),
  },
  { brand: "gemini", match: (id) => id.includes("gemini") || id.includes("gemma") },
  { brand: "qwen", match: (id) => id.includes("qwen") || id.includes("qwq") },
  { brand: "grok", match: (id) => id.includes("grok") },
  { brand: "kimi", match: (id) => id.includes("kimi") || id.includes("moonshot") },
  { brand: "minimax", match: (id) => id.includes("minimax") },
  { brand: "doubao", match: (id) => id.includes("doubao") || id.includes("seed") },
  { brand: "zai", match: (id) => id.includes("glm") || id.includes("zhipu") || id.includes("zai") },
];

function detectModelBrand(modelId: string, ownedBy?: string): ModelBrandId {
  const id = modelId.trim().toLowerCase();
  const owner = (ownedBy ?? "").trim().toLowerCase();
  const hit = BRAND_RULES.find((r) => r.match(id, owner));
  if (hit) return hit.brand;
  return "generic";
}
export function ModelBrandIcon(props: { readonly modelId: string; readonly ownedBy?: string }) {
  const brand = detectModelBrand(props.modelId, props.ownedBy);
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/50">
      <CliBrandIcon cliId={brand} className="size-4" />
    </span>
  );
}
