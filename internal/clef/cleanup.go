package clef

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/supervisor"
)

const (
	cleanupCategoryArchivedSessions = "archived_sessions"
	cleanupCategoryColdArchives     = "cold_archives"
	cleanupCategoryEphemeralRuns    = "ephemeral_runs"
	cleanupCategoryStaleWorktrees   = "stale_worktrees"
	cleanupCategorySandboxTmp       = "sandbox_tmp"
	cleanupColdArchiveAge           = 7 * 24 * time.Hour
)

type cleanupPathTarget struct {
	baseRoot string
	path     string
}

type cleanupRoots struct {
	solirHome   string
	sandboxRoot string
}

type cleanupCategoryOutcome struct {
	bytesFreed   int64
	itemsRemoved int
	warnings     []string
}

func (g *Gateway) registerCleanupHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_SCAN] = g.opStorageCleanupScan
	g.handlers[clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_RUN] = g.opStorageCleanupRun
}

func (g *Gateway) resolveCleanupRoots() cleanupRoots {
	roots := cleanupRoots{
		solirHome: cleanCleanupRoot(g.cfg.SolirHome),
	}
	if g.cfg.Policy != nil {
		snap := g.cfg.Policy.Snapshot()
		roots.sandboxRoot = cleanCleanupRoot(snap.RootPath)
	}
	return roots
}

func cleanCleanupRoot(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.ContainsAny(trimmed, "\x00\r\n") {
		return ""
	}
	clean := filepath.Clean(trimmed)
	if clean == "." || clean == "/" {
		return ""
	}
	return clean
}

func (g *Gateway) opStorageCleanupScan(_ context.Context, conn *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "scanning storage cleanup requires local native host"); err != nil {
		return nil, err
	}
	roots := g.resolveCleanupRoots()
	categories := []*clefpb.StorageCleanupCategory{
		g.scanArchivedSessionsCategory(roots),
		scanColdArchivesCategory(roots),
		g.scanEphemeralRunsCategory(roots),
		g.scanStaleWorktreesCategory(roots),
		scanSandboxTmpCategory(roots),
	}
	var totalBytes int64
	for _, cat := range categories {
		totalBytes += cat.GetBytes()
	}
	return &clefpb.StorageCleanupScanResponse{
		TotalBytes: totalBytes,
		Categories: categories,
	}, nil
}

func (g *Gateway) opStorageCleanupRun(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "running storage cleanup requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.StorageCleanupRunRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	roots := g.resolveCleanupRoots()
	selected, unknownWarnings := parseCleanupCategorySelection(in.GetCategoryIds())
	var bytesFreed int64
	itemsRemoved := 0
	warnings := append([]string(nil), unknownWarnings...)

	for _, catID := range selected {
		res := g.runCleanupCategory(ctx, roots, catID)
		bytesFreed += res.bytesFreed
		itemsRemoved += res.itemsRemoved
		warnings = append(warnings, res.warnings...)
	}

	sessionsArchived, compactWarn := g.runCleanupCompactColdSessions(in.GetCompactColdSessions())
	if compactWarn != "" {
		warnings = append(warnings, compactWarn)
	}
	indexRebuilt, indexWarn := g.runCleanupRebuildIndex(in.GetRebuildSearchIndex())
	if indexWarn != "" {
		warnings = append(warnings, indexWarn)
	}

	return &clefpb.StorageCleanupRunResponse{
		BytesFreed:       bytesFreed,
		ItemsRemoved:     clampInt32(itemsRemoved),
		SessionsArchived: clampInt32(sessionsArchived),
		IndexRebuilt:     indexRebuilt,
		Warnings:         warnings,
	}, nil
}

func parseCleanupCategorySelection(raw []string) ([]string, []string) {
	valid := map[string]bool{
		cleanupCategoryArchivedSessions: true,
		cleanupCategoryColdArchives:     true,
		cleanupCategoryEphemeralRuns:    true,
		cleanupCategoryStaleWorktrees:   true,
		cleanupCategorySandboxTmp:       true,
	}
	seen := make(map[string]bool, len(raw))
	var selected []string
	var warnings []string
	for _, item := range raw {
		id := strings.ToLower(strings.TrimSpace(item))
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		if !valid[id] {
			warnings = append(warnings, fmt.Sprintf("unknown cleanup category %q", item))
			continue
		}
		selected = append(selected, id)
	}
	return selected, warnings
}

func (g *Gateway) runCleanupCategory(ctx context.Context, roots cleanupRoots, catID string) cleanupCategoryOutcome {
	switch catID {
	case cleanupCategoryArchivedSessions:
		return g.cleanArchivedSessions(ctx, roots)
	case cleanupCategoryColdArchives:
		return removeCleanupTargets(collectColdArchiveTargets(roots))
	case cleanupCategoryEphemeralRuns:
		return removeCleanupTargets(g.collectEphemeralRunTargets(roots))
	case cleanupCategoryStaleWorktrees:
		return removeCleanupTargets(g.collectStaleWorktreeTargets(roots))
	case cleanupCategorySandboxTmp:
		return removeCleanupTargets(collectSandboxTmpTargets(roots))
	default:
		return cleanupCategoryOutcome{}
	}
}

func (g *Gateway) runCleanupCompactColdSessions(enabled bool) (int, string) {
	if !enabled {
		return 0, ""
	}
	if g.cfg.Sessions == nil {
		return 0, "session store unavailable for cold session compaction"
	}
	archivedIDs, err := g.cfg.Sessions.ArchiveColdSessions(cleanupColdArchiveAge)
	if err != nil {
		return len(archivedIDs), fmt.Sprintf("compact cold sessions failed: %v", err)
	}
	return len(archivedIDs), ""
}

func (g *Gateway) runCleanupRebuildIndex(enabled bool) (bool, string) {
	if !enabled {
		return false, ""
	}
	if g.cfg.Sessions == nil {
		return false, "session store unavailable for search index rebuild"
	}
	if err := g.cfg.Sessions.RebuildDerivedIndex(); err != nil {
		return false, fmt.Sprintf("rebuild search index failed: %v", err)
	}
	return true, ""
}

func (g *Gateway) scanArchivedSessionsCategory(roots cleanupRoots) *clefpb.StorageCleanupCategory {
	archivedIDs := g.listArchivedSessionIDs()
	var totalBytes int64
	sessionsRoot := ""
	if roots.solirHome != "" {
		sessionsRoot = filepath.Join(roots.solirHome, "sessions")
	}
	for _, sid := range archivedIDs {
		if sessionsRoot == "" || !isSingleSafeSegment(sid) {
			continue
		}
		sessDir := filepath.Join(sessionsRoot, sid)
		if isContainedNonSymlinkPath(sessionsRoot, sessDir) {
			totalBytes += measurePathBytes(sessDir)
		}
	}
	return &clefpb.StorageCleanupCategory{
		Id:          cleanupCategoryArchivedSessions,
		Label:       "Archived sessions",
		Bytes:       totalBytes,
		ItemCount:   clampInt32(len(archivedIDs)),
		SafeDefault: false,
	}
}

func (g *Gateway) listArchivedSessionIDs() []string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	var ids []string
	for sid, sess := range g.sessionsMeta {
		if sess.GetArchived() {
			ids = append(ids, sid)
		}
	}
	slices.Sort(ids)
	return ids
}

func (g *Gateway) cleanArchivedSessions(ctx context.Context, roots cleanupRoots) cleanupCategoryOutcome {
	removed, deletedIDs := g.collectArchivedForPurge(nil)
	if len(deletedIDs) == 0 {
		return cleanupCategoryOutcome{}
	}
	slices.Sort(deletedIDs)
	sessionsRoot := ""
	if roots.solirHome != "" {
		sessionsRoot = filepath.Join(roots.solirHome, "sessions")
	}
	var bytesFreed int64
	for _, sid := range deletedIDs {
		if sessionsRoot == "" || !isSingleSafeSegment(sid) {
			continue
		}
		sessDir := filepath.Join(sessionsRoot, sid)
		if isContainedNonSymlinkPath(sessionsRoot, sessDir) {
			bytesFreed += measurePathBytes(sessDir)
		}
	}
	g.teardownPurgedArchivedSessions(ctx, removed)
	g.removeSessionsStorage(deletedIDs)
	warnings := removeResidualSessionDirs(sessionsRoot, deletedIDs)
	g.savePersistedState()
	return cleanupCategoryOutcome{
		bytesFreed:   bytesFreed,
		itemsRemoved: len(deletedIDs),
		warnings:     warnings,
	}
}

func (g *Gateway) teardownPurgedArchivedSessions(ctx context.Context, removed []*clefpb.Session) {
	for _, sess := range removed {
		sid := sess.GetId()
		if g.cfg.Loop != nil {
			g.cfg.Loop.StopSession(sid)
		}
		if g.adapters != nil {
			g.adapters.DropSession(sid)
		}
		g.revokeSessionRelayGrants(sid)
		g.deleteSessionCheckpointsAndSubagents(sid)
		g.cleanupSessionWorktree(ctx, sess, g.ProjectDir(sess.GetProjectId()))
	}
}

func removeResidualSessionDirs(sessionsRoot string, deletedIDs []string) []string {
	if sessionsRoot == "" {
		return nil
	}
	var warnings []string
	for _, sid := range deletedIDs {
		if !isSingleSafeSegment(sid) {
			continue
		}
		sessDir := filepath.Join(sessionsRoot, sid)
		if !isContainedNonSymlinkPath(sessionsRoot, sessDir) {
			continue
		}
		if err := os.RemoveAll(sessDir); err != nil {
			warnings = append(warnings, fmt.Sprintf("remove archived session %s: %v", sid, err))
		}
	}
	return warnings
}

func scanColdArchivesCategory(roots cleanupRoots) *clefpb.StorageCleanupCategory {
	targets := collectColdArchiveTargets(roots)
	return buildTargetsCategory(cleanupCategoryColdArchives, "Cold session archives", true, targets)
}

func collectColdArchiveTargets(roots cleanupRoots) []cleanupPathTarget {
	if roots.solirHome == "" {
		return nil
	}
	archiveRoot := filepath.Join(roots.solirHome, "archive")
	entries, err := os.ReadDir(archiveRoot)
	if err != nil {
		return nil
	}
	var targets []cleanupPathTarget
	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() && !strings.HasSuffix(name, ".jsonl.zst") {
			continue
		}
		cand := filepath.Join(archiveRoot, name)
		if !isContainedNonSymlinkPath(archiveRoot, cand) {
			continue
		}
		targets = append(targets, cleanupPathTarget{baseRoot: archiveRoot, path: cand})
	}
	return targets
}

func (g *Gateway) scanEphemeralRunsCategory(roots cleanupRoots) *clefpb.StorageCleanupCategory {
	targets := g.collectEphemeralRunTargets(roots)
	return buildTargetsCategory(cleanupCategoryEphemeralRuns, "Orphaned ephemeral runs", true, targets)
}

func (g *Gateway) collectEphemeralRunTargets(roots cleanupRoots) []cleanupPathTarget {
	if roots.sandboxRoot == "" {
		return nil
	}
	runsRoot := filepath.Join(roots.sandboxRoot, "runs")
	entries, err := os.ReadDir(runsRoot)
	if err != nil {
		return nil
	}
	var targets []cleanupPathTarget
	for _, entry := range entries {
		if !entry.IsDir() || g.isLiveRunID(entry.Name()) {
			continue
		}
		cand := filepath.Join(runsRoot, entry.Name())
		if !isContainedNonSymlinkPath(runsRoot, cand) {
			continue
		}
		targets = append(targets, cleanupPathTarget{baseRoot: runsRoot, path: cand})
	}
	return targets
}

func (g *Gateway) isLiveRunID(runID string) bool {
	if g.cfg.Runs == nil {
		return false
	}
	run, ok := g.cfg.Runs.GetRun(runID)
	if !ok {
		return false
	}
	return run.State == supervisor.RunQueued ||
		run.State == supervisor.RunRunning ||
		run.State == supervisor.RunWaitingApproval
}

func (g *Gateway) scanStaleWorktreesCategory(roots cleanupRoots) *clefpb.StorageCleanupCategory {
	targets := g.collectStaleWorktreeTargets(roots)
	return buildTargetsCategory(cleanupCategoryStaleWorktrees, "Stale worktrees", true, targets)
}

func (g *Gateway) collectStaleWorktreeTargets(roots cleanupRoots) []cleanupPathTarget {
	protected := g.collectProtectedWorktreePaths()
	var raw []cleanupPathTarget
	if roots.solirHome != "" {
		raw = append(raw, collectSolirProjectWorktrees(roots.solirHome)...)
	}
	if roots.sandboxRoot != "" {
		raw = append(raw, collectSandboxWorktrees(roots.sandboxRoot, protected)...)
	}
	seen := make(map[string]bool, len(raw))
	var out []cleanupPathTarget
	for _, target := range raw {
		if !isContainedNonSymlinkPath(target.baseRoot, target.path) {
			continue
		}
		canon := canonicalCleanupPath(target.path)
		if seen[canon] || isProtectedCleanupTarget(target.path, canon, protected) {
			continue
		}
		seen[canon] = true
		out = append(out, target)
	}
	return out
}

func (g *Gateway) collectProtectedWorktreePaths() []string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	seen := make(map[string]bool)
	var out []string
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		clean := filepath.Clean(trimmed)
		if !seen[clean] {
			seen[clean] = true
			out = append(out, clean)
		}
		canon := canonicalCleanupPath(clean)
		if canon != "" && !seen[canon] {
			seen[canon] = true
			out = append(out, canon)
		}
	}
	for _, sess := range g.sessionsMeta {
		if sess.GetArchived() {
			continue
		}
		add(sess.GetWorktreePath())
	}
	for _, proj := range g.projectsMeta {
		add(proj.GetDir())
		for _, d := range proj.GetDirs() {
			add(d)
		}
	}
	return out
}

func collectSolirProjectWorktrees(solirHome string) []cleanupPathTarget {
	projectsRoot := filepath.Join(solirHome, "projects")
	projEntries, err := os.ReadDir(projectsRoot)
	if err != nil {
		return nil
	}
	var out []cleanupPathTarget
	for _, projEntry := range projEntries {
		if !projEntry.IsDir() {
			continue
		}
		wtRoot := filepath.Join(projectsRoot, projEntry.Name(), "worktrees")
		if !isContainedNonSymlinkPath(projectsRoot, wtRoot) {
			continue
		}
		out = append(out, collectDirectSubdirTargets(wtRoot)...)
	}
	return out
}

func collectSandboxWorktrees(sandboxRoot string, protected []string) []cleanupPathTarget {
	wtRoot := filepath.Join(sandboxRoot, "worktrees")
	entries, err := os.ReadDir(wtRoot)
	if err != nil {
		return nil
	}
	var out []cleanupPathTarget
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		cand := filepath.Join(wtRoot, entry.Name())
		if !isContainedNonSymlinkPath(wtRoot, cand) {
			continue
		}
		if isDirectWorktreeDir(cand, protected) {
			out = append(out, cleanupPathTarget{baseRoot: wtRoot, path: cand})
			continue
		}
		out = append(out, collectDirectSubdirTargets(cand)...)
	}
	return out
}

func isDirectWorktreeDir(dir string, protected []string) bool {
	if _, err := os.Lstat(filepath.Join(dir, ".git")); err == nil {
		return true
	}
	canon := canonicalCleanupPath(dir)
	for _, p := range protected {
		if p == dir || p == canon {
			return true
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, e := range entries {
		if !e.IsDir() {
			return true
		}
	}
	return false
}

func collectDirectSubdirTargets(root string) []cleanupPathTarget {
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var out []cleanupPathTarget
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		cand := filepath.Join(root, entry.Name())
		if !isContainedNonSymlinkPath(root, cand) {
			continue
		}
		out = append(out, cleanupPathTarget{baseRoot: root, path: cand})
	}
	return out
}

func isProtectedCleanupTarget(cleanTarget, canonTarget string, protected []string) bool {
	for _, p := range protected {
		if isSameOrAncestorCleanupPath(cleanTarget, p) || isSameOrAncestorCleanupPath(canonTarget, p) {
			return true
		}
	}
	return false
}

func scanSandboxTmpCategory(roots cleanupRoots) *clefpb.StorageCleanupCategory {
	targets := collectSandboxTmpTargets(roots)
	return buildTargetsCategory(cleanupCategorySandboxTmp, "Sandbox temporary files", true, targets)
}

func collectSandboxTmpTargets(roots cleanupRoots) []cleanupPathTarget {
	if roots.sandboxRoot == "" {
		return nil
	}
	sessionsRoot := filepath.Join(roots.sandboxRoot, "sessions")
	sessEntries, err := os.ReadDir(sessionsRoot)
	if err != nil {
		return nil
	}
	var out []cleanupPathTarget
	for _, sessEntry := range sessEntries {
		if !sessEntry.IsDir() {
			continue
		}
		tmpDir := filepath.Join(sessionsRoot, sessEntry.Name(), "tmp")
		if !isContainedNonSymlinkPath(sessionsRoot, tmpDir) {
			continue
		}
		out = append(out, collectDirectEntryTargets(tmpDir)...)
	}
	return out
}

func collectDirectEntryTargets(root string) []cleanupPathTarget {
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var out []cleanupPathTarget
	for _, entry := range entries {
		cand := filepath.Join(root, entry.Name())
		if !isContainedNonSymlinkPath(root, cand) {
			continue
		}
		out = append(out, cleanupPathTarget{baseRoot: root, path: cand})
	}
	return out
}

func buildTargetsCategory(id, label string, safeDefault bool, targets []cleanupPathTarget) *clefpb.StorageCleanupCategory {
	var totalBytes int64
	for _, target := range targets {
		totalBytes += measurePathBytes(target.path)
	}
	return &clefpb.StorageCleanupCategory{
		Id:          id,
		Label:       label,
		Bytes:       totalBytes,
		ItemCount:   clampInt32(len(targets)),
		SafeDefault: safeDefault,
	}
}

func removeCleanupTargets(targets []cleanupPathTarget) cleanupCategoryOutcome {
	var outcome cleanupCategoryOutcome
	for _, target := range targets {
		if !isContainedNonSymlinkPath(target.baseRoot, target.path) {
			continue
		}
		size := measurePathBytes(target.path)
		if err := os.RemoveAll(target.path); err != nil {
			outcome.warnings = append(outcome.warnings, fmt.Sprintf("remove %s: %v", filepath.Base(target.path), err))
			continue
		}
		outcome.bytesFreed += size
		outcome.itemsRemoved++
	}
	return outcome
}

func measurePathBytes(target string) int64 {
	info, err := os.Lstat(target)
	if err != nil || info.Mode()&os.ModeSymlink != 0 {
		return 0
	}
	if !info.IsDir() {
		return info.Size()
	}
	var total int64
	walkErr := filepath.WalkDir(target, func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d.Type()&os.ModeSymlink != 0 || d.IsDir() {
			return nil
		}
		fInfo, statErr := d.Info()
		if statErr == nil {
			total += fInfo.Size()
		}
		return nil
	})
	if walkErr != nil {
		return total
	}
	return total
}

func isContainedNonSymlinkPath(baseRoot, target string) bool {
	if baseRoot == "" || target == "" {
		return false
	}
	if strings.ContainsAny(baseRoot, "\x00\r\n") || strings.ContainsAny(target, "\x00\r\n") {
		return false
	}
	cleanBase := filepath.Clean(baseRoot)
	cleanTarget := filepath.Clean(target)
	if !isStrictChildCleanupPath(cleanBase, cleanTarget) {
		return false
	}
	if !verifyNoSymlinksFromBase(cleanBase, cleanTarget) {
		return false
	}
	resolvedBase := canonicalCleanupPath(cleanBase)
	resolvedTarget := canonicalCleanupPath(cleanTarget)
	return isStrictChildCleanupPath(resolvedBase, resolvedTarget)
}

func verifyNoSymlinksFromBase(cleanBase, cleanTarget string) bool {
	rel, err := filepath.Rel(cleanBase, cleanTarget)
	if err != nil {
		return false
	}
	cur := cleanBase
	for part := range strings.SplitSeq(rel, string(filepath.Separator)) {
		if part == "" || part == "." {
			continue
		}
		cur = filepath.Join(cur, part)
		info, lErr := os.Lstat(cur)
		if lErr != nil || info.Mode()&os.ModeSymlink != 0 {
			return false
		}
	}
	return true
}

func canonicalCleanupPath(p string) string {
	clean := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		return filepath.Clean(resolved)
	}
	return clean
}

func isStrictChildCleanupPath(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	if rel == "." || rel == ".." {
		return false
	}
	return !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func isSameOrAncestorCleanupPath(parent, child string) bool {
	if parent == "" || child == "" {
		return false
	}
	rel, err := filepath.Rel(parent, child)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func isSingleSafeSegment(raw string) bool {
	s := strings.TrimSpace(raw)
	if s == "" || s == "." || s == ".." {
		return false
	}
	return !strings.ContainsAny(s, `/\`) && !strings.Contains(s, "..")
}
