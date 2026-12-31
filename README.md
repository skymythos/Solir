<div align="center">

<picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset=".github/assets/hero-mobile-dark.svg">
  <source media="(max-width: 640px)" srcset=".github/assets/hero-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.svg">
  <img src=".github/assets/hero-light.svg" width="100%" alt="Solir — Coding agents, side by side">
</picture>

<p>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/Apache_2.0-475569?style=flat-square"></a>
  <a href="https://github.com/skymythos/Solir/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/skymythos/Solir?style=flat-square&amp;label=&amp;color=1252da"></a>
  <a href="https://skymythos.ai/docs/solir/quick-start/"><img alt="macOS 26+" src="https://img.shields.io/badge/macOS_26%2B-263959?style=flat-square"></a>
  <a href="https://github.com/skymythos/Solir/actions/workflows/ci.yml"><img alt="Quick CI on main" src="https://img.shields.io/github/actions/workflow/status/skymythos/Solir/ci.yml?branch=main&amp;label=CI&amp;style=flat-square"></a>
</p>

**Solir is an open-source, local-first workspace for coding agents.**

[**Download&nbsp;for&nbsp;macOS**](https://github.com/skymythos/Solir/releases/latest) · [Take&nbsp;a&nbsp;tour](https://skymythos.ai/solir/#tour) · [Quick&nbsp;start](#quick-start) · [Docs](https://skymythos.ai/docs/solir/) · [Build&nbsp;from&nbsp;source](#build-from-source) · [Contribute](CONTRIBUTING.md)

</div>

## One fix, two coding agents

Your API client retries a failed request twice. Ask Codex to fix the retry policy while Claude Code writes regression tests. Each agent works in a separate Git worktree in the same local project.

In **Tasks Overview**, review the diff on `fix/retry` and decide whether to approve the push while tests are still running on `test/retry`.

<picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset=".github/assets/workspace-mobile-dark.png">
  <source media="(max-width: 640px)" srcset=".github/assets/workspace-mobile-light.png">
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/workspace-dark.webp">
  <img src=".github/assets/workspace-light.png" width="100%" alt="Solir Tasks Overview for Orbit. Retry policy needs approval and Retry edge cases is running.">
</picture>

*Orbit sample data from the [product tour](https://skymythos.ai/solir/#tour). View the full board in [light](.github/assets/workspace-light.png) or [dark](.github/assets/workspace-dark.webp) mode.*

## Why Solir?

| When you want to… | In Solir |
| --- | --- |
| [Investigate before editing](docs/user-guide.md#open-a-repository) | Ask questions in the read-only project chat, then open a writable thread for the fix. |
| [Work on two changes at once](docs/user-guide.md#coordinate-two-tasks) | Check the starting point and files for each worktree. Track both branches on one board. |
| [Get a second opinion](docs/user-guide.md#follow-up-or-switch-agents) | Switch agents in the same conversation and review what context the next agent will receive. |
| [Try another approach](docs/user-guide.md#try-a-different-answer) | Branch from an earlier turn or use Side Chat to explore a question without interrupting the main thread. |
| [Check an agent's work](docs/user-guide.md#use-the-workbench) | Keep the conversation visible while you read the diff, run tests in a terminal or inspect the result in a browser. |

## Quick start

### 1. Install Solir

[Download the latest release](https://github.com/skymythos/Solir/releases/latest) for **macOS 26 or later**. Choose the `arm64` DMG for Apple Silicon or `x86_64` for Intel. Open the disk image and drag Solir into Applications.

### 2. Connect a coding agent

Install a supported CLI such as Codex or Claude Code. Open Solir, select **Connect a tool** and follow the sign-in prompts. If the tool is missing, open **Settings → Safety & Isolation → Local Agent CLI Discovery** and specify its executable path.

### 3. Open your first project

Choose **Add local project**, select a repository and click **Review access**. Check the root directory and branch. You can change the coordinator under **Advanced settings** before selecting **Open project**.

Choose a connected agent and start in **Read only** mode. Try this in any repository.

> Find the main entry point and trace one request through the code. Show me which test covers it and where I should look next.

Follow the file references in the reply. When you're ready to make changes, choose **New Thread → Can edit** on the project row. Review the starting point and included files before creating the worktree.

[Desktop manual](docs/user-guide.md) · [Installation walkthrough](https://skymythos.ai/docs/solir/quick-start/) · [Workspace and tasks](https://skymythos.ai/docs/solir/workspace-and-clis/) · [Sandbox and approvals](https://skymythos.ai/docs/solir/sandbox-and-approvals/)

## Key features

### Conversations and handoffs

- Queue a follow-up or steer a running agent. Review the context before handing the conversation to another agent.
- Edit an earlier prompt, compare answers or start a branch from a saved turn. Switching answers leaves files on disk unchanged.
- Bring a Side Chat answer back to your draft and edit it before sending.

### Workbench and code review

- Arrange the editor, terminal, browser and diff beside a conversation. Pin tabs or move a tool to a separate window.
- Inspect changes by turn, file or hunk. Stage selected changes and review what will go into your commit.
- Switch between the board and grouped list in **Tasks Overview** to find active work and pending approvals.

### Local history and permissions

Solir stores project metadata and conversation history on your computer. Review the requested action and its scope before granting access. Your connected agent may send messages, files or code to its model provider.

## How it works

<picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset=".github/assets/architecture-mobile-dark.svg">
  <source media="(max-width: 640px)" srcset=".github/assets/architecture-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/architecture-dark.svg">
  <img src=".github/assets/architecture-light.svg" width="100%" alt="The desktop app uses a private solird process. The slr CLI uses a standalone solird process. Both use Clef over Unix sockets for sessions, projects and agent execution.">
</picture>

The Tauri 2 desktop app hosts a React and TypeScript workspace and starts its own Go daemon, `solird`. The command-line client connects to a separately started daemon. Both use **Clef**, a Protobuf protocol that carries requests, events and terminal data over a Unix socket.

When you send a prompt, `solird` records it in the session log and returns a run ID. A runtime adapter connects the session to the selected agent. The desktop workspace keeps drafts, open tools and panel layouts separate as you switch conversations.

[Architecture](docs/architecture.md) · [Native components](docs/native-components.md) · [Client invariants](docs/standards/stave-invariants.md)

## Supported agents

| Integration | Coding agents |
| --- | --- |
| Native adapters | OpenAI Codex, Claude Code |
| Agent Client Protocol (ACP) | Antigravity, DeepSeek Harness, Gemini CLI, Grok Build, OpenCode, Pi Coding Agent, Qwen Code |

Available models, tools and controls depend on your installed CLI, account and platform. This README describes the `main` branch. Check the [release notes](https://github.com/skymythos/Solir/releases) for your build.

## Build from source

### macOS desktop

From the repository root, use [Go](go.mod) 1.27.5, [Node.js](.node-version) 26.15.1, [pnpm](package.json) 9, Rust, Xcode and the macOS 26 SDK or later.

```sh
pnpm install --frozen-lockfile
make build-macos
open dist/Solir.app
```

Use `make run-tauri` to launch the desktop host with the embedded canvas. For UI development, `pnpm dev` runs the canvas with an in-memory development connection. `pnpm build` also produces a preview at `dist/preview/index.html`. The production canvas requires a native host.

See [desktop setup](apps/desktop/README.md) for storage and platform details. `make package-dmg` creates a disk image and checksum. `make build-updater` builds the standalone update verifier.

### Standalone daemon and CLI

Use Go 1.27.5 on a system with Unix domain sockets. **Quit the desktop app first** if both instances use the same `SOLIR_HOME` (default `~/.solir`). To run them concurrently, give each instance its own home.

Start the daemon in one terminal.

```sh
make run-solird
```

In another terminal at the repository root, use the same `SOLIR_HOME`. The CLI connects to `$SOLIR_HOME/run/solird.sock`.

```sh
./bin/slr projects
./bin/slr sessions
./bin/slr agent list
./bin/slr model list
./bin/slr im list
./bin/slr help
```

With Codex configured, replace `PROJECT_ID` with an ID from `slr projects`.

```sh
./bin/slr run -project PROJECT_ID -tool codex "Explain the project entry points"
```

The receipt includes `session=` and `run=` IDs. Replace `SESSION_ID` with the session ID to read the latest output or continue the conversation.

```sh
./bin/slr read SESSION_ID
./bin/slr run -session SESSION_ID "Which tests cover those entry points?"
```

Use `make run-tui` for an interactive client. Stop the standalone daemon before reopening the desktop app with the same home.

## Repository structure

| Path | What lives here |
| --- | --- |
| [apps/desktop](apps/desktop) · [apps/canvas](apps/canvas) | Tauri desktop host and React application entry |
| [packages/ui-react](packages/ui-react) · [packages/stave](packages/stave) | Workspace components, interaction state and controllers |
| [cmd/solird](cmd/solird) · [cmd/slr](cmd/slr) | Daemon and CLI entry points |
| [internal](internal) | Sessions, runtime adapters, worktrees and sandboxed execution |
| [proto](proto) · [packages/protocol](packages/protocol) | Clef message definitions and client protocol |
| [formal](formal) · [tests](tests) | Formal models and end-to-end tests |

## Documentation

- **[Desktop manual](docs/user-guide.md)** · [Editing threads](docs/user-guide.md#start-an-editing-thread) · [Approvals](docs/user-guide.md#handle-approvals) · [Verification and merge](docs/user-guide.md#verify-and-merge) · [Recovery](docs/user-guide.md#resume-after-an-interruption)
- **User guides** · [English](https://skymythos.ai/docs/solir/) · [Chinese](https://skymythos.ai/zh/docs/solir/)
- **Interface** · [Design system](docs/design-system.md) · [Localization](docs/i18n-architecture.md)
- **Connections** · [IM channels](docs/im-plugin-guide.md) · [Self-hosted relay](deploy/byo-relay/README.md)

## Contributing and verification

Start with the [contributor guide](CONTRIBUTING.md), [workflow](docs/workflow.md) and [repository rules](AGENTS.md). Run `make check-fast` for a local edit in a clean, single-task checkout. See the contributor guide for feature checks and integration requirements.

## SkyMythos ecosystem

Use [Solir](https://skymythos.ai/solir/) for local development. [Skyloom](https://github.com/skymythos/skyloom) powers SkyMythos Harness for shared workflows and managed agents. [AI-Gateway](https://skymythos.ai/ai-gateway/) routes model requests and tracks usage.

See the [open-core boundary](docs/open-core-boundary.md) for details on local and managed capabilities.

## License

Solir is licensed under the [Apache License 2.0](LICENSE).
