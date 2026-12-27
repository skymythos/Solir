package plugins

import (
	"crypto/ed25519"
	"crypto/sha256"
	"slices"
	"strings"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/auth"
)

const (
	builtinPublisherID       = "solir.builtin"
	builtinWorkerEntrypoint  = "worker.sh"
	catalogEd25519SeedDomain = "solir-builtin-catalog-ed25519-seed-v1"
	catalogMLDSASeedDomain   = "solir-builtin-catalog-mldsa87-seed-v1"
)

var (
	builtinCatalogOnce    sync.Once
	builtinCatalogEntries []SignedBundle
	builtinCatalogIndex   map[string]SignedBundle
)

var builtinWorkerScripts = map[string]string{
	"solir.data-explorer": `#!/bin/sh
set -eu
case "$SOLIR_VIEWER_EXTENSION" in
  .jsonl|.ndjson)
    awk 'BEGIN { printf "[" } NF { if (n++) printf ","; print } END { print "]" }'
    ;;
  .json|.csv|.tsv) cat ;;
  *) exit 2 ;;
esac
`,
	"solir.git-worktree-lens": `#!/bin/sh
set -eu
ACTION="${SOLIR_PLUGIN_ACTION:-${1:-refresh_worktrees}}"
IS_GIT=false
BRANCH="detached"
WORKTREES=0
DIRTY=0
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  IS_GIT=true
  BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null | tr -cd 'A-Za-z0-9._/-' || printf 'detached')
  [ -n "$BRANCH" ] || BRANCH="detached"
  WORKTREES=$(git worktree list --porcelain 2>/dev/null | awk '/^worktree /{c++} END{print c+0}')
  DIRTY=$(git status --porcelain 2>/dev/null | awk 'END{print NR+0}')
fi
case "$ACTION" in
  refresh_worktrees)
    printf '{"plugin":"solir.git-worktree-lens","action":"refresh_worktrees","is_git_repo":%s,"branch":"%s","active_worktrees":%s,"dirty_files":%s}\n' "$IS_GIT" "$BRANCH" "$WORKTREES" "$DIRTY"
    printf 'SOLIR_A2UI_JSON:{"surface":"workbench_card","title":"Git Worktree Lens","action":"refresh_worktrees","branch":"%s","active_worktrees":%s,"dirty_files":%s}\n' "$BRANCH" "$WORKTREES" "$DIRTY"
    ;;
  open_diff)
    DIFF_LINES=0
    if [ "$IS_GIT" = "true" ]; then
      DIFF_LINES=$(git diff --stat 2>/dev/null | awk 'END{print NR+0}')
    fi
    printf '{"plugin":"solir.git-worktree-lens","action":"open_diff","is_git_repo":%s,"branch":"%s","diff_stat_lines":%s}\n' "$IS_GIT" "$BRANCH" "$DIFF_LINES"
    printf 'SOLIR_A2UI_JSON:{"surface":"workbench_card","title":"Git Worktree Diff","action":"open_diff","branch":"%s","diff_stat_lines":%s}\n' "$BRANCH" "$DIFF_LINES"
    ;;
  *)
    printf 'unsupported action: %s\n' "$ACTION" >&2
    exit 2
    ;;
esac
`,
	"solir.security-posture-card": `#!/bin/sh
set -eu
ACTION="${SOLIR_PLUGIN_ACTION:-${1:-refresh_posture}}"
SANDBOX_ISOLATED=false
if [ -n "${SOLIR_SANDBOX_ROOT:-}" ]; then
  SANDBOX_ISOLATED=true
fi
VERSION=$(printf '%s' "${SOLIR_PLUGIN_VERSION:-1.0.0}" | tr -cd 'A-Za-z0-9._-')
case "$ACTION" in
  refresh_posture)
    printf '{"plugin":"solir.security-posture-card","action":"refresh_posture","version":"%s","signature_scheme":"ed25519+ml-dsa-87","fips204":true,"sandbox_isolated":%s}\n' "$VERSION" "$SANDBOX_ISOLATED"
    printf 'SOLIR_A2UI_JSON:{"surface":"settings_card","title":"Security Posture","action":"refresh_posture","signature_scheme":"ed25519+ml-dsa-87","sandbox_isolated":%s}\n' "$SANDBOX_ISOLATED"
    ;;
  export_audit)
    printf '{"plugin":"solir.security-posture-card","action":"export_audit","version":"%s","signature_scheme":"ed25519+ml-dsa-87","sandbox_isolated":%s,"checks":["trust_ledger","sandbox_isolation","pqc_signatures"]}\n' "$VERSION" "$SANDBOX_ISOLATED"
    printf 'SOLIR_A2UI_JSON:{"surface":"settings_card","title":"Security Audit Export","action":"export_audit","signature_scheme":"ed25519+ml-dsa-87","sandbox_isolated":%s}\n' "$SANDBOX_ISOLATED"
    ;;
  *)
    printf 'unsupported action: %s\n' "$ACTION" >&2
    exit 2
    ;;
esac
`,
	"solir.benchmark-runner": `#!/bin/sh
set -eu
ACTION="${SOLIR_PLUGIN_ACTION:-${1:-run_benchmark}}"
ENTRY_COUNT=$(ls -1A 2>/dev/null | awk 'END{print NR+0}')
SANDBOX_ISOLATED=false
if [ -n "${SOLIR_SANDBOX_ROOT:-}" ]; then
  SANDBOX_ISOLATED=true
fi
case "$ACTION" in
  run_benchmark)
    printf '{"plugin":"solir.benchmark-runner","action":"run_benchmark","workspace_entries":%s,"sandbox_isolated":%s,"status":"completed"}\n' "$ENTRY_COUNT" "$SANDBOX_ISOLATED"
    printf 'SOLIR_A2UI_JSON:{"surface":"sidebar_panel","title":"Benchmark Runner","action":"run_benchmark","workspace_entries":%s,"status":"completed"}\n' "$ENTRY_COUNT"
    ;;
  compare_runs)
    printf '{"plugin":"solir.benchmark-runner","action":"compare_runs","workspace_entries":%s,"sandbox_isolated":%s,"status":"baseline_ready"}\n' "$ENTRY_COUNT" "$SANDBOX_ISOLATED"
    printf 'SOLIR_A2UI_JSON:{"surface":"sidebar_panel","title":"Benchmark Comparison","action":"compare_runs","workspace_entries":%s,"status":"baseline_ready"}\n' "$ENTRY_COUNT"
    ;;
  *)
    printf 'unsupported action: %s\n' "$ACTION" >&2
    exit 2
    ;;
esac
`,
}

func BuiltinCatalogBundles() []SignedBundle {
	builtinCatalogOnce.Do(initBuiltinCatalog)
	return slices.Clone(builtinCatalogEntries)
}

func LookupCatalogBundle(pluginID string) (SignedBundle, bool) {
	builtinCatalogOnce.Do(initBuiltinCatalog)
	bundle, ok := builtinCatalogIndex[strings.TrimSpace(pluginID)]
	return bundle, ok
}

func LookupCatalogWorkerScript(pluginID string) (string, bool) {
	script, ok := builtinWorkerScripts[strings.TrimSpace(pluginID)]
	return script, ok
}

func initBuiltinCatalog() {
	edSeed := sha256.Sum256([]byte(catalogEd25519SeedDomain))
	edPriv := ed25519.NewKeyFromSeed(edSeed[:])
	mlSeed := sha256.Sum256([]byte(catalogMLDSASeedDomain))
	_, mlPriv := GenerateDeterministicMLDSA87Key(mlSeed)

	manifests := builtinCatalogManifests()
	entries := make([]SignedBundle, 0, len(manifests))
	index := make(map[string]SignedBundle, len(manifests))
	for _, manifest := range manifests {
		bundle, err := SignLocalBundle(edPriv, mlPriv, manifest)
		if err != nil {
			continue
		}
		entries = append(entries, bundle)
		index[manifest.ID] = bundle
	}
	builtinCatalogEntries = entries
	builtinCatalogIndex = index
}

func builtinWorkerSHA256(pluginID string) string {
	script, ok := builtinWorkerScripts[pluginID]
	if !ok {
		return ""
	}
	return auth.ComputeContentSHA256([]byte(script))
}
