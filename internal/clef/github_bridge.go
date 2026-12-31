package clef

import (
	"context"
	"fmt"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	"log/slog"
	"strings"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	ghplugin "github.com/SkyMythos-ai/skybot/internal/plugins/github"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const pullRequestMerged = "MERGED"

const prMergeSyncCooldown = 10 * time.Second

type githubMergedSyncLimiter struct {
	mu       sync.Mutex
	lastSync map[string]time.Time
}

func (l *githubMergedSyncLimiter) allow(projectDir string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.lastSync == nil {
		l.lastSync = make(map[string]time.Time)
	}
	now := time.Now()
	if prev, ok := l.lastSync[projectDir]; ok && now.Sub(prev) < prMergeSyncCooldown {
		return false
	}
	l.lastSync[projectDir] = now
	return true
}

func (g *Gateway) updateSessionBoundPRs(sessionID string, prURLs []string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sid]
	var updated *clefpb.Session
	if ok {
		updated = proto.Clone(orig).(*clefpb.Session)
		updated.BoundPrUrls = append([]string(nil), prURLs...)
		updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sid] = updated
	}
	g.stateMu.Unlock()
	if !ok {
		return
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, updated)
}

func (g *Gateway) handleGitHubPRWatchEvent(ev ghplugin.PRWatchEvent) error {
	sid := strings.TrimSpace(ev.SessionID)
	if sid == "" || ev.NoticeID == "" || g.sessionSnapshot(sid) == nil {
		return fmt.Errorf("missing PR observation identity or destination")
	}
	state := ev.CurrentStatus.State
	if ev.CurrentStatus.Merged {
		state = pullRequestMerged
	}
	text := fmt.Sprintf(
		"PR Watch [%s]: %s/%s#%d (%s) state=%s mergeable=%s review=%s remote-head=%s remote-checks=%s",
		ev.Mode,
		ev.Ref.Owner,
		ev.Ref.Repo,
		ev.Ref.Number,
		ev.Ref.URL,
		state,
		ev.CurrentStatus.Mergeable,
		ev.CurrentStatus.ReviewDecision, ev.CurrentStatus.HeadSHA, ev.CurrentStatus.ChecksState,
	)
	return g.recordNotice(orchestration.Notice{Session: sid, ID: ev.NoticeID, Plugin: ghplugin.PluginID, Tool: ghplugin.PluginID, Text: text})
}

func (g *Gateway) handleGitHubPRMerged(limiter *githubMergedSyncLimiter, sessionID string, ref ghplugin.PRRef, baseBranch string) {
	sid := strings.TrimSpace(sessionID)
	branch := strings.TrimSpace(baseBranch)
	if sid == "" || !isSafeGitBranchName(branch) {
		return
	}
	repoDir := g.sessionRepoDir(sid)
	if repoDir == "" || !limiter.allow(repoDir) {
		return
	}
	ctx, cancel := mergedPullSyncBudget.bind(context.Background())
	defer cancel()

	head, err := g.runGitSyncCommand(ctx, sid, repoDir, "git", "branch", "--show-current")
	if err != nil || strings.TrimSpace(head.Stdout) != branch {
		return
	}
	statusRes, err := g.runGitSyncCommand(ctx, sid, repoDir, "git", "status", "--porcelain")
	if err != nil || strings.TrimSpace(statusRes.Stdout) != "" {
		g.appendPluginNoticeBlock(
			sid,
			ghplugin.PluginID,
			fmt.Sprintf("PR %s/%s#%d merged on remote; skipped local fast-forward sync because working tree is dirty.", ref.Owner, ref.Repo, ref.Number),
			false,
		)
		return
	}
	if _, err := g.runGitSyncCommand(ctx, sid, repoDir, "git", "fetch", "--prune", "origin"); err != nil {
		g.appendPluginNoticeBlock(
			sid,
			ghplugin.PluginID,
			fmt.Sprintf("PR %s/%s#%d merged on remote; git fetch failed: %v", ref.Owner, ref.Repo, ref.Number, err),
			true,
		)
		return
	}
	if _, err := g.runGitSyncCommand(ctx, sid, repoDir, "git", "merge", "--ff-only", "origin/"+branch); err != nil {
		g.appendPluginNoticeBlock(
			sid,
			ghplugin.PluginID,
			fmt.Sprintf("PR %s/%s#%d merged on remote; git merge --ff-only origin/%s skipped: %v", ref.Owner, ref.Repo, ref.Number, branch, err),
			true,
		)
		return
	}
	g.appendPluginNoticeBlock(
		sid,
		ghplugin.PluginID,
		fmt.Sprintf("PR %s/%s#%d merged; fast-forwarded local branch from origin/%s.", ref.Owner, ref.Repo, ref.Number, branch),
		false,
	)
}

func (g *Gateway) sessionRepoDir(sessionID string) string {
	session := g.sessionSnapshot(sessionID)
	dir, err := g.resolveWritableSessionDir(session.GetProjectId(), sessionID)
	if err != nil {
		return ""
	}
	return dir
}

func (g *Gateway) runGitSyncCommand(ctx context.Context, sessionID, repoDir string, argv ...string) (sandbox.ConnectorExecResult, error) {
	res, err := sandbox.RunConnectorCommand(ctx, sandbox.ConnectorCommandSpec{
		Driver:      g.cfg.Driver,
		SandboxRoot: g.resolveSandboxRootPath(),
		UserHome:    g.cfg.UserHome,
		RootDir:     repoDir,
		SessionID:   sessionID,
		Argv:        argv,
		Limit:       sandbox.GitSyncLimit(),
	})
	if err != nil {
		return res, err
	}
	if res.ExitCode != 0 {
		return res, fmt.Errorf("exit %d: %s", res.ExitCode, strings.TrimSpace(res.Stderr))
	}
	return res, nil
}

func (g *Gateway) appendPluginNoticeBlock(sessionID, pluginID, text string, isErr bool) {
	scrubbed := strings.TrimSpace(text)
	if g.scrubber != nil {
		scrubbed = g.scrubber.ScrubString(scrubbed)
	}
	blockID := fmt.Sprintf("plugin-notice-%d", time.Now().UnixNano())
	if g.cfg.Sessions != nil {
		payload := map[string]string{"role": "system", "content": scrubbed, "pluginId": pluginID}
		if isErr {
			payload["isError"] = "true"
		}
		if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: sessionID,
			CLI:       pluginID,
			Type:      "plugin.notice",
			BlockID:   blockID,
			BlockKind: sessionlog.BlockNotice,
			Payload:   payload,
		}); err != nil {
			slog.Debug("append plugin notice failed", "sessionId", sessionID, "pluginId", pluginID, "err", err)
		}
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sessionID, &clefpb.StreamBlock{
		Id:        blockID,
		SessionId: sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE,
		ToolId:    pluginID,
		Content:   scrubbed,
		Streaming: false,
		Meta:      &clefpb.StreamBlockMeta{IsError: isErr},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
}

func isGitBranchRune(r rune) bool {
	switch {
	case r >= 'a' && r <= 'z':
		return true
	case r >= 'A' && r <= 'Z':
		return true
	case r >= '0' && r <= '9':
		return true
	case r == '/' || r == '_' || r == '-' || r == '.':
		return true
	default:
		return false
	}
}

func isSafeGitBranchName(branch string) bool {
	if branch == "" || strings.HasPrefix(branch, "-") || strings.Contains(branch, "..") {
		return false
	}
	for _, r := range branch {
		if !isGitBranchRune(r) {
			return false
		}
	}
	return true
}
