package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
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
		Def: piruntime.ToolDef{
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

func (r *Runtime) InvokeTool(ctx context.Context, call plugins.PluginToolCall) (piruntime.ToolResult, error) {
	switch call.ToolName {
	case "github_get_pr_status":
		return r.toolGetPRStatus(ctx, call.Input)
	case "github_get_pr_details":
		return r.toolGetPRDetails(ctx, call.Input)
	case "github_get_pr_changes":
		return r.toolGetPRChanges(ctx, call.Input)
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
	case "github_merge_pr":
		return r.toolMergePR(ctx, call.Input)
	default:
		return piruntime.ToolResult{}, fmt.Errorf("unknown github tool %q", call.ToolName)
	}
}

func (r *Runtime) toolGetPRStatus(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		PR string `json:"pr"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	ref, err := ParsePRRef(in.PR, r.defaultHost())
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	tok, err := r.requireToken(ctx, ref.Host)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	st, err := r.client.GetPRStatus(ctx, ref, tok)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(st)
}

func (r *Runtime) toolGetPRDetails(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		PR string `json:"pr"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	ref, err := ParsePRRef(in.PR, r.defaultHost())
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	tok, err := r.requireToken(ctx, ref.Host)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	details, err := r.client.GetPRDetails(ctx, ref, tok)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(details)
}

func (r *Runtime) toolGetPRChanges(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		PR string `json:"pr"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	ref, err := ParsePRRef(in.PR, r.defaultHost())
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	tok, err := r.requireToken(ctx, ref.Host)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	st, err := r.client.GetPRStatus(ctx, ref, tok)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	key := ObservationKey(ref)
	prevSig, changed := r.recordObservation(key, st)
	return jsonResult(map[string]any{
		"key":                key,
		"changed":            changed,
		"previous_signature": prevSig,
		"current_signature":  st.Signature,
		"status":             st,
	})
}

func (r *Runtime) toolListIssues(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		Owner string `json:"owner"`
		Repo  string `json:"repo"`
		Host  string `json:"host"`
		State string `json:"state"`
		Limit int    `json:"limit"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if strings.TrimSpace(in.Owner) == "" || strings.TrimSpace(in.Repo) == "" {
		return piruntime.ToolResult{}, errors.New("owner and repo are required")
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	issues, err := r.client.ListIssues(ctx, host, strings.TrimSpace(in.Owner), strings.TrimSpace(in.Repo), in.State, in.Limit, tok)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(issues)
}

func (r *Runtime) toolManageSessionPRs(sessionID string, raw json.RawMessage) (piruntime.ToolResult, error) {
	if r.cfg.BridgeIndex == nil {
		return piruntime.ToolResult{}, errors.New("bridge index is unavailable")
	}
	var in struct {
		Action string `json:"action"`
		PR     string `json:"pr"`
		Mode   string `json:"mode"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return piruntime.ToolResult{}, errors.New("session_id is required")
	}
	return r.applySessionPRAction(sid, strings.ToLower(strings.TrimSpace(in.Action)), in.PR, in.Mode)
}

func (r *Runtime) applySessionPRAction(sid, action, prRaw, modeRaw string) (piruntime.ToolResult, error) {
	if action == "list" {
		refs, err := r.cfg.BridgeIndex.ListPRSessionRefs(sid)
		if err != nil {
			return piruntime.ToolResult{}, err
		}
		return jsonResult(refs)
	}
	ref, err := ParsePRRef(prRaw, r.defaultHost())
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	switch action {
	case "attach", "set_mode":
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
			return piruntime.ToolResult{}, err
		}
	case "detach":
		if err := r.cfg.BridgeIndex.DeletePRSessionRef(sid, ref.URL); err != nil {
			return piruntime.ToolResult{}, err
		}
	default:
		return piruntime.ToolResult{}, fmt.Errorf("unsupported action %q", action)
	}
	refs, err := r.cfg.BridgeIndex.ListPRSessionRefs(sid)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	r.notifySessionPRsChanged(sid, refs)
	return jsonResult(refs)
}

func (r *Runtime) toolCreatePR(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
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
		return piruntime.ToolResult{}, err
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	created, err := r.client.CreatePR(ctx, host, in.Owner, in.Repo, in.Title, in.Body, in.Head, in.Base, in.Draft, tok)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(created)
}

func (r *Runtime) toolReplyReviewThread(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
		Body     string `json:"body"`
		Host     string `json:"host"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if strings.TrimSpace(in.ThreadID) == "" || strings.TrimSpace(in.Body) == "" {
		return piruntime.ToolResult{}, errors.New("thread_id and body are required")
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	replyURL, err := r.client.ReplyReviewThread(ctx, host, strings.TrimSpace(in.ThreadID), in.Body, tok)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]string{"url": replyURL})
}

func (r *Runtime) toolResolveReviewThread(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
		Host     string `json:"host"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if strings.TrimSpace(in.ThreadID) == "" {
		return piruntime.ToolResult{}, errors.New("thread_id is required")
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	resolved, err := r.client.ResolveReviewThread(ctx, host, strings.TrimSpace(in.ThreadID), tok)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]bool{"resolved": resolved})
}

func (r *Runtime) toolCommentIssue(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		Owner  string `json:"owner"`
		Repo   string `json:"repo"`
		Number int    `json:"number"`
		Body   string `json:"body"`
		Host   string `json:"host"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if strings.TrimSpace(in.Owner) == "" || strings.TrimSpace(in.Repo) == "" || in.Number <= 0 || strings.TrimSpace(in.Body) == "" {
		return piruntime.ToolResult{}, errors.New("owner, repo, number, and body are required")
	}
	host := r.resolveHost(in.Host)
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	commentURL, err := r.client.CommentIssue(ctx, host, strings.TrimSpace(in.Owner), strings.TrimSpace(in.Repo), in.Number, in.Body, tok)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]string{"url": commentURL})
}

func (r *Runtime) toolMergePR(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		PR            string `json:"pr"`
		Method        string `json:"method"`
		CommitTitle   string `json:"commit_title"`
		CommitMessage string `json:"commit_message"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	ref, err := ParsePRRef(in.PR, r.defaultHost())
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	tok, err := r.requireToken(ctx, ref.Host)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	res, err := r.client.MergePR(ctx, ref, in.Method, in.CommitTitle, in.CommitMessage, tok)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(res)
}

func jsonResult(v any) (piruntime.ToolResult, error) {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return piruntime.TextToolResult(string(raw), nil), nil
}
