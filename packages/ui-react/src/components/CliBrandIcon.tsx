import { useId, type ComponentType } from "react";
import { Cpu, Globe } from "lucide-react";
import { SolirLogoMark } from "./SolirLogoMark";
import {
  CLAUDE_PATH,
  DEEPSEEK_PATH,
  OPENAI_PATH,
  GEMINI_PATH,
  QWEN_PATH,
  GROK_PATH,
  KIMI_PATHS,
  MINIMAX_PATH,
  DOUBAO_SEGMENTS,
  SKYMYTHOS_WING_PATH,
  ZAI_PATH,
} from "./brands/brandPaths";

export const FALLBACK_CLI_NAMES: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  agy: "Antigravity CLI",
  gemini: "Gemini CLI",
  qwen: "Qwen Code",
  pi: "Pi Runtime",
  dsh: "DeepSeek Harness",
  opencode: "OpenCode",
  grok: "Grok Build",
  auto: "Auto Router",
};

export function resolveCliDisplayName(id: string, name?: string): string {
  const key = id.trim().toLowerCase();
  const trimmedName = (name ?? "").trim();
  if (trimmedName && trimmedName.toLowerCase() !== key) return trimmedName;
  const fallback = FALLBACK_CLI_NAMES[key];
  if (Object.hasOwn(FALLBACK_CLI_NAMES, key) && fallback) return fallback;
  if (trimmedName) return trimmedName;
  return id;
}

type CliIconProps = { readonly className: string };

function ClaudeCliIcon({ className }: CliIconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={CLAUDE_PATH} fill="#D97757" />
    </svg>
  );
}

function OpenAIIcon({ className }: CliIconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d={OPENAI_PATH} fillRule="evenodd" />
    </svg>
  );
}

function GeminiCliIcon({ className }: CliIconProps) {
  const uid = useId();
  const g0 = `${uid}-g0`;
  const g1 = `${uid}-g1`;
  const g2 = `${uid}-g2`;
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={GEMINI_PATH} fill="#3186FF" />
      <path d={GEMINI_PATH} fill={`url(#${g0})`} />
      <path d={GEMINI_PATH} fill={`url(#${g1})`} />
      <path d={GEMINI_PATH} fill={`url(#${g2})`} />
      <defs>
        <linearGradient id={g0} gradientUnits="userSpaceOnUse" x1="7" x2="11" y1="15.5" y2="12">
          <stop stopColor="#08B962" />
          <stop offset="1" stopColor="#08B962" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={g1} gradientUnits="userSpaceOnUse" x1="8" x2="11.5" y1="5.5" y2="11">
          <stop stopColor="#F94543" />
          <stop offset="1" stopColor="#F94543" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={g2} gradientUnits="userSpaceOnUse" x1="3.5" x2="17.5" y1="13.5" y2="12">
          <stop stopColor="#FABC12" />
          <stop offset=".46" stopColor="#FABC12" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function QwenCliIcon({ className }: CliIconProps) {
  const uid = useId();
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={uid} x1="0%" x2="100%" y1="0%" y2="0%">
          <stop offset="0%" stopColor="#6336E7" />
          <stop offset="100%" stopColor="#6F69F7" />
        </linearGradient>
      </defs>
      <path d={QWEN_PATH} fill={`url(#${uid})`} />
    </svg>
  );
}

function DeepSeekCliIcon({ className }: CliIconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={DEEPSEEK_PATH} fill="#4D6BFE" />
    </svg>
  );
}

function GrokCliIcon({ className }: CliIconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d={GROK_PATH} fillRule="evenodd" />
    </svg>
  );
}

const codexMark = new URL("./brands/codex-color.svg", import.meta.url).href;
const antigravityMark = new URL("./brands/antigravity.png", import.meta.url).href;

function CodexIcon({ className }: CliIconProps) {
  return (
    <img
      alt=""
      aria-hidden="true"
      draggable={false}
      src={codexMark}
      className={`${className} scale-125`}
    />
  );
}

function AntigravityIcon({ className }: CliIconProps) {
  return (
    <img alt="" aria-hidden="true" draggable={false} src={antigravityMark} className={className} />
  );
}

const CLI_ICON_MAP: Readonly<Record<string, ComponentType<CliIconProps>>> = {
  claude: ClaudeCliIcon,
  "claude-code": ClaudeCliIcon,
  codex: CodexIcon,
  "codex-cli": CodexIcon,
  openai: OpenAIIcon,
  agy: AntigravityIcon,
  antigravity: AntigravityIcon,
  gemini: GeminiCliIcon,
  qwen: QwenCliIcon,
  pi: ({ className }) => (
    <svg viewBox="140 140 520 520" className={className} fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M165.29 165.29 H517.36 V400 H400 V517.36 H282.65 V634.72 H165.29 Z M282.65 282.65 V400 H400 V282.65 Z"
      />
      <path d="M517.36 400 H634.72 V634.72 H517.36 Z" />
    </svg>
  ),
  dsh: DeepSeekCliIcon,
  deepseek: DeepSeekCliIcon,
  grok: GrokCliIcon,
  opencode: ({ className }) => (
    <svg viewBox="76 76 360 360" className={className} fill="currentColor" aria-hidden="true">
      <path d="M320 224V352H192V224H320Z" fillOpacity="0.28" />
      <path fillRule="evenodd" d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z" />
    </svg>
  ),
  auto: SolirLogoMark,
  kimi: ({ className }) => (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d={KIMI_PATHS[0]} />
      <path d={KIMI_PATHS[1]} />
    </svg>
  ),
  minimax: ({ className }) => (
    <svg viewBox="0 0 24 24" className={className} fill="#e2167e" aria-hidden="true">
      <path d={MINIMAX_PATH} />
    </svg>
  ),
  doubao: ({ className }) => (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      {DOUBAO_SEGMENTS.map((seg) => (
        <path key={seg.d} d={seg.d} fill={seg.fill} />
      ))}
    </svg>
  ),
  zai: ({ className }) => (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d={ZAI_PATH} />
    </svg>
  ),
  skymythos: ({ className }) => (
    <svg viewBox="0 0 256 306" className={className} fill="currentColor" aria-hidden="true">
      <path d={SKYMYTHOS_WING_PATH} />
    </svg>
  ),
  apigo: ({ className }) => <Globe className={className} aria-hidden="true" />,
};

export function CliBrandIcon({
  cliId,
  className = "size-3.5 shrink-0",
}: {
  readonly cliId: string;
  readonly className?: string;
}) {
  const normalized = cliId.trim().toLowerCase();
  let Icon: ComponentType<CliIconProps> = Cpu;
  if (Object.hasOwn(CLI_ICON_MAP, normalized)) Icon = CLI_ICON_MAP[normalized] ?? Cpu;
  return (
    <span className="inline-flex shrink-0 items-center justify-center" data-cli-icon={normalized}>
      <Icon className={className} aria-hidden="true" />
    </span>
  );
}
