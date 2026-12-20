package clef

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func mustWriteCleanupBytes(t *testing.T, path string, size int) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, bytes.Repeat([]byte("a"), size), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func findCleanupCategory(t *testing.T, resp *clefpb.StorageCleanupScanResponse, id string) *clefpb.StorageCleanupCategory {
	t.Helper()
	for _, cat := range resp.GetCategories() {
		if cat.GetId() == id {
			return cat
		}
	}
	t.Fatalf("cleanup category %q not found in %+v", id, resp.GetCategories())
	return nil
}

func TestStorageCleanupAndDetectHostAppsEnforceLocalHostOnlyTrust(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	remotePeer := PeerContext{
		Transport:       "iroh-p2p",
		DevicePubKeyHex: strings.Repeat("c", 64),
	}
	unpairedPeer := PeerContext{Transport: "iroh-p2p"}
	localPeer := PeerContext{Transport: "unix-socket"}

	ops := []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_SCAN,
		clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_RUN,
		clefpb.ClefOp_CLEF_OP_TOOLS_DETECT_HOST_APPS,
	}
	for _, op := range ops {
		if code, _, _, ok := AuthorizeOp(remotePeer, op); ok || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected paired remote peer denied for %s, got ok=%v code=%v", op.String(), ok, code)
		}
		if code, _, _, ok := AuthorizeOp(unpairedPeer, op); ok || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected unpaired peer denied for %s, got ok=%v code=%v", op.String(), ok, code)
		}
		if code, _, _, ok := AuthorizeOp(localPeer, op); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
			t.Fatalf("expected local IPC peer allowed for %s, got ok=%v code=%v", op.String(), ok, code)
		}
		if _, err := invokePeerOp(t, gw, remotePeer, op, nil); err == nil {
			t.Fatalf("expected direct handler rejection for remote peer on %s", op.String())
		}
	}
}

func TestStorageCleanupScanAndSelectiveRunAcrossAllFiveCategories(t *testing.T) {
	gw, solirHome, userHome := newStageCGateway(t)
	sandboxRoot := gw.cfg.Policy.Snapshot().RootPath

	projectRepo := filepath.Join(userHome, "real-repo")
	mustWriteCleanupBytes(t, filepath.Join(projectRepo, "main.go"), 500)

	activeWorktree := filepath.Join(sandboxRoot, "worktrees", "proj-1", "wt-active")
	mustWriteCleanupBytes(t, filepath.Join(activeWorktree, "keep.txt"), 333)

	manualWorktree := filepath.Join(sandboxRoot, "worktrees", "proj-1", "manual")
	mustWriteCleanupBytes(t, filepath.Join(manualWorktree, "old.txt"), 120)

	unmanagedWorktree := filepath.Join(solirHome, "projects", "proj-1", "worktrees", "unmanaged")
	mustWriteCleanupBytes(t, filepath.Join(unmanagedWorktree, "legacy.txt"), 80)

	gw.stateMu.Lock()
	gw.projectsMeta["proj-1"] = &clefpb.Project{Id: "proj-1", Name: "Demo", Dir: projectRepo}
	gw.sessionsMeta["sess-active"] = &clefpb.Session{
		Id:           "sess-active",
		ProjectId:    "proj-1",
		WorktreeMode: "worktree",
		WorktreePath: activeWorktree,
		Archived:     false,
	}
	gw.sessionsMeta["sess-arch-1"] = &clefpb.Session{
		Id:        "sess-arch-1",
		ProjectId: "proj-1",
		Archived:  true,
	}
	gw.stateMu.Unlock()

	mustWriteCleanupBytes(t, filepath.Join(solirHome, "sessions", "sess-active", "events.0001.jsonl"), 777)
	mustWriteCleanupBytes(t, filepath.Join(solirHome, "sessions", "sess-arch-1", "events.0001.jsonl"), 256)

	mustWriteCleanupBytes(t, filepath.Join(solirHome, "archive", "sess-old", "events.0001.jsonl.zst"), 111)
	mustWriteCleanupBytes(t, filepath.Join(solirHome, "archive", "standalone.jsonl.zst"), 44)

	mustWriteCleanupBytes(t, filepath.Join(sandboxRoot, "runs", "run-orphan-1", "ephemeral", "settings.json"), 64)
	mustWriteCleanupBytes(t, filepath.Join(sandboxRoot, "sessions", "sess-active", "tmp", "scratch.tmp"), 95)
	mustWriteCleanupBytes(t, filepath.Join(sandboxRoot, "sessions", "sess-arch-1", "tmp", "cache.tmp"), 35)

	outsideDir := t.TempDir()
	outsideSentinel := filepath.Join(outsideDir, "precious.txt")
	mustWriteCleanupBytes(t, outsideSentinel, 999)
	if err := os.Symlink(outsideDir, filepath.Join(sandboxRoot, "runs", "run-symlink-escape")); err != nil {
		t.Fatalf("symlink: %v", err)
	}
	if err := os.Symlink(outsideSentinel, filepath.Join(solirHome, "archive", "evil.jsonl.zst")); err != nil {
		t.Fatalf("symlink archive: %v", err)
	}

	scanMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_SCAN, &clefpb.StorageCleanupScanRequest{})
	if err != nil {
		t.Fatalf("scan failed: %v", err)
	}
	scan := scanMsg.(*clefpb.StorageCleanupScanResponse)
	if len(scan.GetCategories()) != 4 {
		t.Fatalf("expected 4 categories, got %d", len(scan.GetCategories()))
	}

	catArch := findCleanupCategory(t, scan, cleanupCategoryArchivedSessions)
	if catArch.GetSafeDefault() || catArch.GetItemCount() != 1 || catArch.GetBytes() != 256 {
		t.Fatalf("unexpected archived_sessions category: %+v", catArch)
	}
	catCold := findCleanupCategory(t, scan, cleanupCategoryColdArchives)
	if !catCold.GetSafeDefault() || catCold.GetItemCount() != 2 || catCold.GetBytes() != 155 {
		t.Fatalf("unexpected cold_archives category: %+v", catCold)
	}
	catRuns := findCleanupCategory(t, scan, cleanupCategoryEphemeralRuns)
	if !catRuns.GetSafeDefault() || catRuns.GetItemCount() != 1 || catRuns.GetBytes() != 64 {
		t.Fatalf("unexpected ephemeral_runs category: %+v", catRuns)
	}
	catTmp := findCleanupCategory(t, scan, cleanupCategorySandboxTmp)
	if !catTmp.GetSafeDefault() || catTmp.GetItemCount() != 2 || catTmp.GetBytes() != 130 {
		t.Fatalf("unexpected sandbox_tmp category: %+v", catTmp)
	}
	wantTotal := int64(256 + 155 + 64 + 130)
	if scan.GetTotalBytes() != wantTotal {
		t.Fatalf("expected total_bytes=%d, got %d", wantTotal, scan.GetTotalBytes())
	}

	runMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_RUN, &clefpb.StorageCleanupRunRequest{
		CategoryIds: []string{
			cleanupCategoryColdArchives,
			cleanupCategoryEphemeralRuns,
			cleanupCategorySandboxTmp,
			"nonexistent_bucket",
		},
	})
	if err != nil {
		t.Fatalf("cleanup run failed: %v", err)
	}
	runResp := runMsg.(*clefpb.StorageCleanupRunResponse)
	if runResp.GetBytesFreed() != int64(155+64+130) || runResp.GetItemsRemoved() != 5 {
		t.Fatalf("unexpected safe cleanup run response: %+v", runResp)
	}
	if len(runResp.GetWarnings()) != 1 || !strings.Contains(runResp.GetWarnings()[0], "nonexistent_bucket") {
		t.Fatalf("expected unknown category warning, got %+v", runResp.GetWarnings())
	}

	if _, err := os.Stat(outsideSentinel); err != nil {
		t.Fatalf("outside symlink target must never be deleted: %v", err)
	}
	if _, err := os.Stat(filepath.Join(projectRepo, "main.go")); err != nil {
		t.Fatalf("project source repo must never be deleted: %v", err)
	}
	for _, dir := range []string{manualWorktree, unmanagedWorktree} {
		if _, err := os.Stat(dir); err != nil {
			t.Fatalf("cleanup removed an independent worktree: %v", err)
		}
	}
	if _, err := os.Stat(filepath.Join(activeWorktree, "keep.txt")); err != nil {
		t.Fatalf("active session worktree must never be deleted: %v", err)
	}
	if _, err := os.Stat(filepath.Join(solirHome, "sessions", "sess-active", "events.0001.jsonl")); err != nil {
		t.Fatalf("active session dir must never be deleted: %v", err)
	}
	if _, err := os.Stat(filepath.Join(solirHome, "sessions", "sess-arch-1", "events.0001.jsonl")); err != nil {
		t.Fatalf("unselected archived_sessions must remain untouched: %v", err)
	}

	archRunMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_RUN, &clefpb.StorageCleanupRunRequest{
		CategoryIds: []string{cleanupCategoryArchivedSessions},
	})
	if err != nil {
		t.Fatalf("archived_sessions cleanup failed: %v", err)
	}
	archResp := archRunMsg.(*clefpb.StorageCleanupRunResponse)
	if archResp.GetBytesFreed() != 256 || archResp.GetItemsRemoved() != 1 {
		t.Fatalf("unexpected archived_sessions cleanup response: %+v", archResp)
	}
	if _, err := os.Stat(filepath.Join(solirHome, "sessions", "sess-arch-1")); !os.IsNotExist(err) {
		t.Fatalf("expected archived session dir removed, got err=%v", err)
	}
	gw.stateMu.RLock()
	_, archStillPresent := gw.sessionsMeta["sess-arch-1"]
	_, activeStillPresent := gw.sessionsMeta["sess-active"]
	gw.stateMu.RUnlock()
	if archStillPresent || !activeStillPresent {
		t.Fatalf("expected sess-arch-1 purged and sess-active preserved, got arch=%v active=%v", archStillPresent, activeStillPresent)
	}

	postScanMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_SCAN, &clefpb.StorageCleanupScanRequest{})
	if err != nil {
		t.Fatalf("post-cleanup scan failed: %v", err)
	}
	postScan := postScanMsg.(*clefpb.StorageCleanupScanResponse)
	if postScan.GetTotalBytes() != 0 {
		t.Fatalf("expected 0 reclaimable bytes after full cleanup, got %d (%+v)", postScan.GetTotalBytes(), postScan.GetCategories())
	}
}

func TestStorageCleanupRunCompactsColdSessionsAndRebuildsIndex(t *testing.T) {
	gw, solirHome, _ := newStageCGateway(t)
	if _, _, err := gw.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: "sess-cold-1",
		Title:     "Old Session",
		CLI:       "claude",
		Type:      "message",
		Payload:   map[string]string{"text": "historical cold session payload"},
	}); err != nil {
		t.Fatalf("append cold session: %v", err)
	}

	summaryPath := filepath.Join(solirHome, "sessions", "sess-cold-1", "summary.json")
	raw, err := os.ReadFile(summaryPath)
	if err != nil {
		t.Fatalf("read summary: %v", err)
	}
	var sum sessionlog.SessionSummary
	if err := json.Unmarshal(raw, &sum); err != nil {
		t.Fatalf("unmarshal summary: %v", err)
	}
	sum.UpdatedAt = time.Now().UTC().Add(-14 * 24 * time.Hour)
	updatedRaw, err := json.Marshal(&sum)
	if err != nil {
		t.Fatalf("marshal summary: %v", err)
	}
	if err := os.WriteFile(summaryPath, updatedRaw, 0o600); err != nil {
		t.Fatalf("write old summary: %v", err)
	}
	if err := gw.cfg.Sessions.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	reopened, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	gw.cfg.Sessions = reopened
	t.Cleanup(func() { _ = reopened.Close() })

	runMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_RUN, &clefpb.StorageCleanupRunRequest{
		CompactColdSessions: true,
		RebuildSearchIndex:  true,
	})
	if err != nil {
		t.Fatalf("compact+rebuild run failed: %v", err)
	}
	resp := runMsg.(*clefpb.StorageCleanupRunResponse)
	if resp.GetSessionsArchived() != 1 || !resp.GetIndexRebuilt() || len(resp.GetWarnings()) != 0 {
		t.Fatalf("unexpected compact+rebuild response: %+v", resp)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_RUN, &clefpb.StorageCleanupRunRequest{CategoryIds: []string{cleanupCategoryColdArchives}}); err != nil {
		t.Fatal(err)
	}
	events, err := gw.cfg.Sessions.Replay("sess-cold-1", 0)
	if err != nil || len(events) != 1 {
		t.Fatalf("cleanup removed live session history: %v %v", events, err)
	}
	matches, err := gw.cfg.Sessions.SearchSessions("historical")
	if err != nil || len(matches) == 0 || matches[0].ID != "sess-cold-1" {
		t.Fatalf("expected rebuilt index to find archived cold session, got matches=%+v err=%v", matches, err)
	}
}

func TestGatewayDetectHostAppsGatedByDiscoveryGrant(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	userApps := filepath.Join(userHome, "Applications")
	if err := os.MkdirAll(filepath.Join(userApps, "Cursor.app"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", t.TempDir())

	deniedMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_TOOLS_DETECT_HOST_APPS, &clefpb.DetectHostAppsRequest{})
	if err != nil {
		t.Fatalf("detect host apps before grant failed: %v", err)
	}
	denied := deniedMsg.(*clefpb.DetectHostAppsResponse)
	if denied.GetDiscoveryGranted() || len(denied.GetApps()) != 0 {
		t.Fatalf("expected fail-closed host apps detection, got %+v", denied)
	}

	if _, err := gw.cfg.Policy.SetDiscovery(true, false); err != nil {
		t.Fatal(err)
	}
	grantedMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_TOOLS_DETECT_HOST_APPS, &clefpb.DetectHostAppsRequest{})
	if err != nil {
		t.Fatalf("detect host apps after grant failed: %v", err)
	}
	granted := grantedMsg.(*clefpb.DetectHostAppsResponse)
	if !granted.GetDiscoveryGranted() {
		t.Fatalf("expected discovery_granted=true, got %+v", granted)
	}
	foundCursor := false
	for _, app := range granted.GetApps() {
		if app.GetId() == "cursor" && app.GetInstalled() && app.GetCategory() == "editor" {
			foundCursor = true
		}
	}
	if !foundCursor {
		t.Fatalf("expected Cursor.app detected after discovery grant, got %+v", granted.GetApps())
	}
}

func TestRunningTurnSurvivesEphemeralCleanup(t *testing.T) {
	g, _, _ := newStageCGateway(t)
	roots := g.resolveCleanupRoots()
	sid, runID := "active-session", "active-run"
	g.stateMu.Lock()
	g.sessionsMeta[sid] = &clefpb.Session{Id: sid, ToolId: "claude"}
	g.stateMu.Unlock()
	file := filepath.Join(roots.sandboxRoot, "runs", runID, "ephemeral", "config")
	g.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		mustWriteCleanupBytes(t, file, 20)
		g.setSessionRunStatus(sid, "waiting_approval")
		g.runCleanupCategory(t.Context(), roots, cleanupCategoryEphemeralRuns)
		if _, err := os.Stat(file); err != nil {
			t.Fatal(err)
		}
		return parsedCLIOutput{Text: "complete"}, nil
	}
	req := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", Prompt: "Summarize"}
	if err := g.executeAgentTurn(t.Context(), nil, runID, req); err != nil {
		t.Fatal(err)
	}
	g.runCleanupCategory(t.Context(), roots, cleanupCategoryEphemeralRuns)
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("completed run still present: %v", err)
	}
}
