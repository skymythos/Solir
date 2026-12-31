package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

const (
	githubList    = "list"
	githubAttach  = "attach"
	githubSetMode = "set_mode"
	githubDetach  = "detach"
)

func (r *Runtime) Tools() []plugins.PluginToolSpec {
	return []plugins.PluginToolSpec{
		toolSpec(PluginID, plugins.ToolRiskRead, "github_get_pr_status", "Get GitHub PR Status", "Fetch PR state, mergeability, review decision, and check rollup.", objSchema([]string{"pr"}, map[string]any{
			"pr": strProp("PR URL or owner/repo#number"),
		})),
		toolSpec(PluginID, plugins.ToolRiskRead, "github_get_pr_details", "Get GitHub PR Details", "Fetch PR description, comments, and review threads.", objSchema([]string{"pr"}, map[string]any{
			"pr": strProp("PR URL or owner/repo#number"),
		})),
		toolSpec(PluginID, plugins.ToolRiskRead, "github_get_pr_changes", "Get GitHub PR Changes", "Compare current PR status against last observed snapshot and return delta.", objSchema([]string{"pr"}, map[string]any{
			"pr": strProp("PR URL or owner/repo#number"),
		})),
		toolSpec(PluginID, plugins.ToolRiskRead, "github_list_issues", "List GitHub Issues", "List repository issues by state.", objSchema([]string{"owner", "repo"}, map[string]any{
			"owner": strProp("Repository owner"),
			"repo":  strProp("Repository name"),
			"host":  strProp("Optional GHE host (default github.com)"),
			"state": strProp("open, closed, or all"),
			"limit": map[string]any{"type": "integer"},
		})),
		toolSpec(PluginID, plugins.ToolRiskRead, "github_manage_session_prs", "Manage Session PRs", "List, attach, detach, or configure PR watch mode for the active session.", objSchema([]string{"action"}, map[string]any{
			"action": map[string]any{"type": "string", "enum": []string{"list", "attach", "detach", "set_mode"}},
			"pr":     strProp("PR URL or owner/repo#number"),
			"mode":   map[string]any{"type": "string", "enum": []string{"notify_and_draft", "auto_fix", "off"}},
		})),
		toolSpec(PluginID, plugins.ToolRiskConfirm, "github_create_pr", "Create GitHub PR", "Create a new pull request in a repository.", objSchema([]string{"owner", "repo", "title", "head", "base"}, map[string]any{
			"owner": strProp("Repository owner"),
			"repo":  strProp("Repository name"),
			"title": strProp("PR title"),
			"body":  strProp("PR description"),
			"head":  strProp("Source branch"),
			"base":  strProp("Target base branch"),
			"host":  strProp("Optional GHE host"),
			"draft": map[string]any{"type": "boolean"},
		})),
		toolSpec(PluginID, plugins.ToolRiskConfirm, "github_reply_review_thread", "Reply PR Review Thread", "Post a reply to a pull request review thread.", objSchema([]string{"thread_id", "body"}, map[string]any{
			"thread_id": strProp("GraphQL review thread node ID"),
			"body":      strProp("Reply markdown text"),
			"host":      strProp("Optional GHE host"),
		})),
		toolSpec(PluginID, plugins.ToolRiskConfirm, "github_resolve_review_thread", "Resolve PR Review Thread", "Mark a pull request review thread as resolved.", objSchema([]string{"thread_id"}, map[string]any{
			"thread_id": strProp("GraphQL review thread node ID"),
			"host":      strProp("Optional GHE host"),
		})),
		toolSpec(PluginID, plugins.ToolRiskConfirm, "github_comment_issue", "Comment GitHub Issue or PR", "Add a comment to an issue or pull request.", objSchema([]string{"owner", "repo", "number", "body"}, map[string]any{
			"owner":  strProp("Repository owner"),
			"repo":   strProp("Repository name"),
			"number": map[string]any{"type": "integer"},
			"body":   strProp("Comment text"),
			"host":   strProp("Optional GHE host"),
		})),
		toolSpec(PluginID, plugins.ToolRiskHigh, "github_merge_pr", "Merge GitHub PR", "Merge a pull request (protected by INV-09 approval).", objSchema([]string{"pr"}, map[string]any{
			"pr":             strProp("PR URL or owner/repo#number"),
			"method":         map[string]any{"type": "string", "enum": []string{"squash", "merge", "rebase"}},
			"commit_title":   strProp("Optional merge commit title"),
			"commit_message": strProp("Optional merge commit message"),
		})),
	}
}

func toolSpec(pluginID, riskTier, name, label, desc string, params map[string]any) plugins.PluginToolSpec {
	return plugins.PluginToolSpec{
		PluginID: pluginID,
		RiskTier: riskTier,
		Def: mcp.ToolDef{
			Name:        name,
			Label:       label,
			Description: desc,
			Parameters:  params,
		},
	}
}

func objSchema(required []string, props map[string]any) map[string]any {
	return map[string]any{
		"type":       "object",
		"required":   required,
		"properties": props,
	}
}

func strProp(desc string) map[string]any {
	return map[string]any{"type": "string", "description": desc}
}

func (r *Runtime) InvokeTool(ctx context.Context, call plugins.PluginToolCall) (mcp.ToolResult, error) {
	switch call.ToolName {
	case "github_get_pr_status", "github_get_pr_details", "github_get_pr_changes", "github_merge_pr":
		return r.runPRTool(ctx, call.SessionID, strings.TrimSpace(call.ToolName), call.Input)
	case "github_list_issues":
		return r.toolListIssues(ctx, call.Input)
	case "github_manage_session_prs":
		return r.toolManageSessionPRs(call.SessionID, call.Input)
	case "github_create_pr":
		return r.toolCreatePR(ctx, call.Input)
	case "github_reply_review_thread":
		return r.toolReplyReviewThread(ctx, call.Input)
	case "github_resolve_review_thread":
		return r.toolResolveReviewThread(ctx, call.Input)
	case "github_comment_issue":
		return r.toolCommentIssue(ctx, call.Input)
	default:
		return mcp.ToolResult{}, fmt.Errorf("unknown github tool %q", call.ToolName)
	}
}

func (r *Runtime) authorizePR(ctx context.Context, pr string) (PRRef, string, error) {
	ref, err := ParsePRRef(pr, r.defaultHost())
	if err != nil {
		return PRRef{}, "", err
	}
	token, err := r.requireToken(ctx, ref.Host)
	return ref, token, err
}

func (r *Runtime) runPRTool(ctx context.Context, sessionID, tool string, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		PR            string `json:"pr"`
		Method        string `json:"method"`
		CommitTitle   string `json:"commit_title"`
		CommitMessage string `json:"commit_message"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	ref, tok, err := r.authorizePR(ctx, in.PR)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	if tool == "github_merge_pr" {
		res, err := r.client.MergePR(ctx, ref, in.Method, in.CommitTitle, in.CommitMessage, tok)
		if err != nil {
			return mcp.ToolResult{}, err
		}
		return plugins.JSONToolResult(res)
	}
	if tool == "github_get_pr_details" {
		details, err := r.client.GetPRDetails(ctx, ref, tok)
		if err != nil {
			return mcp.ToolResult{}, err
		}
		return plugins.JSONToolResult(details)
	}
	st, err := r.client.GetPRStatus(ctx, ref, tok)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	if tool == "github_get_pr_status" {
		return plugins.JSONToolResult(st)
	}
	key := ObservationKey(ref)
	prevSig, changed, err := r.recordToolObservation(sessionID, key, st)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]any{
		"key":                key,
		"changed":            changed,
		"previous_signature": prevSig,
		"current_signature":  st.Signature,
		"status":             st,
	})
}

func (r *Runtime) recordToolObservation(sessionID, key string, st PRStatus) (string, bool, error) {
	if r.cfg.BridgeIndex == nil || sessionID == "" {
		return "", false, errors.New("a session and bridge index are required for PR changes")
	}
	cursor := fmt.Sprintf("tool:%q:%s", sessionID, key)
	prev, found, err := r.cfg.BridgeIndex.GetGitHubObservation(cursor)
	if err != nil || found && prev.Signature == st.Signature {
		return prev.Signature, false, err
	}
	err = r.cfg.BridgeIndex.PutGitHubObservation(bridgeindex.GitHubObservation{
		Key: cursor, Signature: st.Signature, HeadSHA: st.HeadSHA, MergeState: st.Mergeable,
	})
	return prev.Signature, err == nil, err
}

func (r *Runtime) toolListIssues(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		Owner string `json:"owner"`
		Repo  string `json:"repo"`
		Host  string `json:"host"`
		State string `json:"state"`
		Limit int    `json:"limit"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	if strings.TrimSpace(in.Owner) == "" || strings.TrimSpace(in.Repo) == "" {
		return mcp.ToolResult{}, errors.New("owner and repo are required")
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	issues, err := r.client.ListIssues(ctx, host, strings.TrimSpace(in.Owner), strings.TrimSpace(in.Repo), in.State, in.Limit, tok)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(issues)
}

func (r *Runtime) toolManageSessionPRs(sessionID string, raw json.RawMessage) (mcp.ToolResult, error) {
	if r.cfg.BridgeIndex == nil {
		return mcp.ToolResult{}, errors.New("bridge index is unavailable")
	}
	var in struct {
		Action string `json:"action"`
		PR     string `json:"pr"`
		Mode   string `json:"mode"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return mcp.ToolResult{}, errors.New("session_id is required")
	}
	return r.applySessionPRAction(sid, strings.ToLower(strings.TrimSpace(in.Action)), in.PR, in.Mode)
}

func (r *Runtime) applySessionPRAction(sid, action, prRaw, modeRaw string) (mcp.ToolResult, error) {
	if action == githubList {
		refs, err := r.cfg.BridgeIndex.ListPRSessionRefs(sid)
		if err != nil {
			return mcp.ToolResult{}, err
		}
		return sessionPRList(refs)
	}
	ref, err := singlePRRef(prRaw, r.defaultHost())
	if err != nil {
		return mcp.ToolResult{}, err
	}
	switch action {
	case githubAttach, githubSetMode:
		mode := normalizeWatchMode(modeRaw, r.defaultWatchMode())
		if err := r.cfg.BridgeIndex.PutPRSessionRef(bridgeindex.PRSessionRef{
			SessionID: sid,
			PRURL:     ref.URL,
			Host:      ref.Host,
			Owner:     ref.Owner,
			Repo:      ref.Repo,
			Number:    ref.Number,
			Pinned:    true,
			Mode:      mode,
		}); err != nil {
			return mcp.ToolResult{}, err
		}
	case githubDetach:
		if err := r.cfg.BridgeIndex.DeletePRSessionRef(sid, ref.URL); err != nil {
			return mcp.ToolResult{}, err
		}
	default:
		return mcp.ToolResult{}, fmt.Errorf("unsupported action %q", action)
	}
	refs, err := r.cfg.BridgeIndex.ListPRSessionRefs(sid)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	r.notifySessionPRsChanged(sid, refs)
	if action != githubDetach {
		r.refreshWatches()
	}
	return sessionPRList(refs)
}

func sessionPRList(refs []bridgeindex.PRSessionRef) (mcp.ToolResult, error) {
	for i := range refs {
		refs[i].Watch = bridgeindex.PRWatchCursor{}
	}
	return plugins.JSONToolResult(refs)
}

func (r *Runtime) toolCreatePR(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		Owner string `json:"owner"`
		Repo  string `json:"repo"`
		Title string `json:"title"`
		Body  string `json:"body"`
		Head  string `json:"head"`
		Base  string `json:"base"`
		Host  string `json:"host"`
		Draft bool   `json:"draft"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	created, err := r.client.CreatePR(ctx, host, in.Owner, in.Repo, in.Title, in.Body, in.Head, in.Base, in.Draft, tok)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(created)
}

func (r *Runtime) toolReplyReviewThread(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
		Body     string `json:"body"`
		Host     string `json:"host"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	if strings.TrimSpace(in.ThreadID) == "" || strings.TrimSpace(in.Body) == "" {
		return mcp.ToolResult{}, errors.New("thread_id and body are required")
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	replyURL, err := r.client.ReplyReviewThread(ctx, host, strings.TrimSpace(in.ThreadID), in.Body, tok)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]string{"url": replyURL})
}

func (r *Runtime) toolResolveReviewThread(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
		Host     string `json:"host"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	if strings.TrimSpace(in.ThreadID) == "" {
		return mcp.ToolResult{}, errors.New("thread_id is required")
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	resolved, err := r.client.ResolveReviewThread(ctx, host, strings.TrimSpace(in.ThreadID), tok)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]bool{"resolved": resolved})
}

func (r *Runtime) toolCommentIssue(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		Owner  string `json:"owner"`
		Repo   string `json:"repo"`
		Number int    `json:"number"`
		Body   string `json:"body"`
		Host   string `json:"host"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	if strings.TrimSpace(in.Owner) == "" || strings.TrimSpace(in.Repo) == "" || in.Number <= 0 || strings.TrimSpace(in.Body) == "" {
		return mcp.ToolResult{}, errors.New("owner, repo, number, and body are required")
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	commentURL, err := r.client.CommentIssue(ctx, host, strings.TrimSpace(in.Owner), strings.TrimSpace(in.Repo), in.Number, in.Body, tok)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]string{"url": commentURL})
}

func singlePRRef(raw, host string) (PRRef, error) {
	refs := ExtractPRRefs(raw, host)
	if len(refs) != 1 {
		return PRRef{}, fmt.Errorf("select exactly one pull request")
	}
	return refs[0], nil
}
