---
type: Design Specification
title: Solir Design System
description: Specifies Solir's dual theme palette, typography stacks, three-layer material hierarchy, and external versus internal brand policy.
tags: [design, theme, typography, liquid-glass, branding]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: macos-glass-swift
    resource: ../../../apps/desktop/native/macos-glass/SolirMacGlassBacking.swift
    title: macOS NSGlassEffectView C-ABI Backing
  - id: liquid-glass-primitive
    resource: ../../../packages/ui-react/src/primitives/LiquidGlassSurface.tsx
    title: React LiquidGlassSurface Primitive
---

# Solir Design System

Solir pairs **editorial warmth in Light Mode** with **precision neutral graphite in Dark Mode**, built on pure sans-serif typography and strict three-layer material separation.

## 1. Dual Theme Palette

### Light Mode — Daylight White Paper, Cool Mineral Frost & Deep Charcoal Ink

Crisp, bright daylight notebook paper paired with cool mineral neutrals and pure system-native macOS Liquid Glass (brick red `#B83B32` is reserved strictly for Layer 2 security gates):

| Token | Value | Role |
| --- | --- | --- |
| `--background` | `#F8F7F2` | Layer 0 primary reading and chat daylight paper canvas |
| `--sidebar` / `--secondary` | `#F1F0EA` | Cool mineral frost rails, inputs, and secondary surfaces |
| `--card` / `--popover` | `#FFFFFF` | Pure crisp white cards, workbench sheets, and popovers |
| `--foreground` | `#191816` | Primary 0.38mm charcoal ink |
| `--muted-foreground` | `#6C6962` | Secondary metadata and captions |
| `--primary` | `#191816` | Brand emphasis & primary buttons (`#F8F7F2` text) |
| `--accent` | `rgba(25, 24, 22, 0.065)` | Active nav pills and selected sidebar rows |
| `--border` / `--border-strong` | `#E6E4DC` / `#CFCBC1` | 1px crisp mineral hairlines |
| `--destructive` | `#B83B32` | Reserved exclusively for Layer 2 `INV-09` security borders & destructive gates |

### Dark Mode — Achromatic Carbon Graphite

Pure neutral dark surfaces inspired by flagship engineering tools (zero blue cast, zero muddy brown, zero ambient glow smears):

| Token | Value | Role |
| --- | --- | --- |
| `--background` | `#131314` | Layer 0 matte neutral carbon canvas |
| `--sidebar` | `#0E0E0F` | Deep neutral side rail |
| `--card` / `--popover` | `#1B1B1D` / `#1E1E20` | Elevated cards, code blocks, popovers |
| `--foreground` | `#F2F2F3` | Crisp off-white primary ink |
| `--muted-foreground` | `#9A9AA0` | Neutral zinc secondary copy |
| `--primary` | `#F4F4F5` | Crisp monochrome primary emphasis (`#0D0D0E` text) |
| `--accent` | `rgba(255, 255, 255, 0.09)` | Active nav pills and selected rows |
| `--border` / `--border-strong` | `rgba(255, 255, 255, 0.08)` / `0.14` | 1px precision hairlines |

Semantic indicators stay restrained across both themes: emerald (`--ok`), amber (`--warn`), and high-contrast red (`--destructive` for Layer 2 security gates).

## 2. Typography

- **UI & Long-Form Prose**: Pure sans-serif stack (`Inter`, `-apple-system`, `SF Pro Text`, `SF Pro Display`, system sans-serif). No serif fonts are used anywhere in the product.
- **Code, Telemetry & Timestamps**: `JetBrains Mono`, `SF Mono`, `ui-monospace` with `font-variant-numeric: tabular-nums`.

## 3. Three-Layer Material Hierarchy

1. **Layer 0 — Solid Content Canvas (100% Opaque)**: Chat messages, diffs, code editors, and terminals render on solid `--background` / `--card` surfaces so long engineering sessions stay razor-sharp.
2. **Layer 1 — Floating Navigation Chrome (Liquid Glass)**: Reserved exclusively for floating navigation elements: sidebar, top module/toolbar capsules, floating composer dock, and popovers.
   - **macOS 26+ (`apps/desktop`)**: Statically links `apps/desktop/native/macos-glass/SolirMacGlassBacking.swift` (`NSGlassEffectView` C-ABI) into the unified Tauri 2 `dist/Solir.app` host, synchronizing behind-DOM glass regions via `window.solirDesktopBridge`.
   - **Canvas Dev/Demo Only**: Mounts MIT `bilalgursen/liquid-glass` WebGL2 refraction strictly in `vite dev` and `design/macos-liquid-glass-demo.html`; tree-shaken to **0 KB** in production embed builds (`apps/canvas/dist/`), enforced by `pnpm check:prod-glass`.
3. **Layer 2 — `SecuritySurface` (`INV-09`, Strictly Opaque)**: High-risk approval dialogs are physically isolated from glass blur and theme overrides so risk metadata, command scope, and authorization buttons remain 100% legible.

## 4. Brand Policy

- **External Brand**: **`Solir`** is the sole user-facing brand across all window titles, badges, menus, dialogs, and CLI output.
- **Internal Architecture Codename**: `Stave` (`@solir/stave`) is restricted strictly to internal package names, source paths, and engineering documentation.

## Composer send control

Start with the familiar action the user wants to take. Before adding a visible mode or a second button, check whether the same control can handle the alternate behavior and show its result where it happens.

Use one circular up-arrow button to send a draft. Keep its glyph, size and color stable when a modifier changes how a follow-up is delivered. Expose the destination and shortcut in the tooltip and accessible name. Show queued messages above the composer and accepted guidance in the conversation. Keep Stop separate.

For design review, compare the same draft at rest, during a run, and with the alternate shortcut held. Check that the arrow stays recognizable, the modifier alone leaves the draft intact, and each submission appears once in the intended place.

## Related Concepts

- [Unified Native Parity Contract](/technical/contracts/native-parity.md)
- [Code Design Standard](/technical/standards/code-design.md)
