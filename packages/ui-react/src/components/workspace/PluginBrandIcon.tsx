import { useId, type ComponentType } from "react";
import { Puzzle } from "lucide-react";
import { cn } from "../../lib/utils";
import {
  BENCHMARK_GAUGE_PATHS,
  DINGTALK_WING_PATH,
  FEISHU_WING_PATHS,
  GIT_WORKTREE_PATHS,
  GITHUB_OCTOCAT_PATH,
  LARK_WING_PATHS,
  resolvePluginBrand,
  SECURITY_POSTURE_PATHS,
  SLACK_SEGMENTS,
  type PluginBrandId,
} from "./pluginBrandPaths";

type BrandIconGlyphProps = { readonly className: string };

function GitHubPluginGlyph({ className }: BrandIconGlyphProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d={GITHUB_OCTOCAT_PATH} fillRule="evenodd" />
    </svg>
  );
}

function SlackPluginGlyph({ className }: BrandIconGlyphProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <g fillRule="evenodd" clipRule="evenodd">
        {SLACK_SEGMENTS.map((seg) => (
          <path key={seg.fill} d={seg.d} fill={seg.fill} />
        ))}
      </g>
    </svg>
  );
}

function FeishuPluginGlyph({ className }: BrandIconGlyphProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={FEISHU_WING_PATHS.upperWing} fill="#00D6B9" />
      <path d={FEISHU_WING_PATHS.lowerWing} fill="#3370FF" />
      <path d={FEISHU_WING_PATHS.innerFold} fill="#133C9A" />
    </svg>
  );
}

function LarkPluginGlyph({ className }: BrandIconGlyphProps) {
  const uid = useId();
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={uid} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3370FF" />
          <stop offset="100%" stopColor="#1D4ED8" />
        </linearGradient>
      </defs>
      <path d={LARK_WING_PATHS.upperWing} fill={`url(#${uid})`} />
      <path d={LARK_WING_PATHS.lowerWing} fill="#00C4CC" />
      <path d={LARK_WING_PATHS.innerFold} fill="#0F3599" />
      <path
        d={LARK_WING_PATHS.meridianArcPrimary}
        fill="none"
        stroke="#3370FF"
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity="0.7"
      />
      <path
        d={LARK_WING_PATHS.meridianArcSecondary}
        fill="none"
        stroke="#00C4CC"
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity="0.7"
      />
    </svg>
  );
}

function GitWorktreePluginGlyph({ className }: BrandIconGlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={GIT_WORKTREE_PATHS.trunk} />
      <path d={GIT_WORKTREE_PATHS.branch} />
      {GIT_WORKTREE_PATHS.nodes.map((node) => (
        <circle
          key={`${node.cx}:${node.cy}`}
          cx={node.cx}
          cy={node.cy}
          r="2.2"
          fill="currentColor"
          stroke="none"
        />
      ))}
    </svg>
  );
}

function BenchmarkPluginGlyph({ className }: BrandIconGlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={BENCHMARK_GAUGE_PATHS.arc} />
      <path d={BENCHMARK_GAUGE_PATHS.ticks} opacity="0.55" />
      <path d={BENCHMARK_GAUGE_PATHS.needle} />
      <circle cx="12" cy="15.4" r="1.5" fill="currentColor" stroke="none" />
      <path d={BENCHMARK_GAUGE_PATHS.base} opacity="0.6" />
    </svg>
  );
}

function SecurityPosturePluginGlyph({ className }: BrandIconGlyphProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
      <path d={SECURITY_POSTURE_PATHS.facet} fill="currentColor" opacity="0.14" />
      <path
        d={SECURITY_POSTURE_PATHS.shield}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path
        d={SECURITY_POSTURE_PATHS.check}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DingTalkPluginGlyph({ className }: BrandIconGlyphProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={DINGTALK_WING_PATH} fill="#0089FF" />
    </svg>
  );
}

function GenericPluginGlyph({ className }: BrandIconGlyphProps) {
  return <Puzzle className={className} aria-hidden="true" />;
}

const PLUGIN_GLYPH_MAP: Readonly<Record<PluginBrandId, ComponentType<BrandIconGlyphProps>>> = {
  github: GitHubPluginGlyph,
  slack: SlackPluginGlyph,
  feishu: FeishuPluginGlyph,
  lark: LarkPluginGlyph,
  dingtalk: DingTalkPluginGlyph,
  "git-worktree-lens": GitWorktreePluginGlyph,
  "benchmark-runner": BenchmarkPluginGlyph,
  "security-posture-card": SecurityPosturePluginGlyph,
  generic: GenericPluginGlyph,
};

const TILE_SIZE_MAP: Readonly<
  Record<"sm" | "md", { readonly box: string; readonly glyph: string }>
> = {
  sm: { box: "size-7 rounded-lg", glyph: "size-4" },
  md: { box: "size-10 rounded-xl", glyph: "size-5" },
};

const TILE_STYLE_MAP: Readonly<Record<PluginBrandId, string>> = {
  github: "border-foreground/12 bg-foreground/[0.045] text-foreground",
  slack:
    "border-[#4A154B]/15 bg-[#4A154B]/[0.06] dark:border-[#E01E5A]/22 dark:bg-[#E01E5A]/[0.10]",
  feishu:
    "border-[#00BFA5]/24 bg-[#00D6B9]/[0.10] dark:border-[#00D6B9]/24 dark:bg-[#00D6B9]/[0.12]",
  lark: "border-[#3370FF]/20 bg-[#3370FF]/[0.08] dark:border-[#3370FF]/25 dark:bg-[#3370FF]/[0.13]",
  dingtalk:
    "border-[#0089FF]/22 bg-[#0089FF]/[0.08] dark:border-[#0089FF]/26 dark:bg-[#0089FF]/[0.13]",
  "git-worktree-lens":
    "border-[#F05032]/20 bg-[#F05032]/[0.08] text-[#D94326] dark:border-[#F05032]/26 dark:bg-[#F05032]/[0.13] dark:text-[#FF6B4A]",
  "benchmark-runner":
    "border-[#D97706]/22 bg-[#F59E0B]/[0.09] text-[#B45309] dark:border-[#F59E0B]/25 dark:bg-[#F59E0B]/[0.13] dark:text-[#FBBF24]",
  "security-posture-card":
    "border-[#059669]/22 bg-[#10B981]/[0.09] text-[#047857] dark:border-[#10B981]/25 dark:bg-[#10B981]/[0.13] dark:text-[#34D399]",
  generic: "border-border bg-secondary/75 text-muted-foreground",
};

export function PluginBrandIcon({
  pluginId,
  size = "md",
  variant = "tile",
  className,
}: {
  readonly pluginId: string | undefined;
  readonly size?: "sm" | "md";
  readonly variant?: "tile" | "inline";
  readonly className?: string;
}) {
  const brand = resolvePluginBrand(pluginId);
  const Glyph = PLUGIN_GLYPH_MAP[brand];

  if (variant === "inline") {
    return (
      <span
        data-plugin-icon={brand}
        className={cn("inline-flex shrink-0 items-center justify-center", className)}
      >
        <Glyph className="size-full" />
      </span>
    );
  }

  const sizeSpec = TILE_SIZE_MAP[size];
  const tileTone = TILE_STYLE_MAP[brand];

  return (
    <span
      data-plugin-icon={brand}
      className={cn(
        "inline-flex shrink-0 items-center justify-center border",
        sizeSpec.box,
        tileTone,
        className
      )}
    >
      <Glyph className={sizeSpec.glyph} />
    </span>
  );
}
