package projection

import (
	"cmp"
	"fmt"
	"slices"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const existingThreadLimit = 12

func formatRuntimeCatalogLine(c *clefpb.CliRuntimeInfo) string {
	var parts []string
	if c.GetMode() == "maas" && c.GetProviderName() != "" {
		parts = append(parts, "maas:"+c.GetProviderName())
	}
	if def := strings.TrimSpace(c.GetDefaultModel()); def != "" {
		parts = append(parts, "default: "+def)
	}
	if models := c.GetModels(); len(models) > 0 {
		parts = append(parts, "models: ["+strings.Join(models, ", ")+"]")
	}
	if efforts := c.GetEffortLevels(); len(efforts) > 0 {
		parts = append(parts, "efforts: ["+strings.Join(efforts, ", ")+"]")
	}
	if len(parts) == 0 {
		return "- " + c.GetId()
	}
	return fmt.Sprintf("- %s (%s)", c.GetId(), strings.Join(parts, "; "))
}

func AvailableThreadRuntimes(clis []*clefpb.CliRuntimeInfo, action string) string {
	var lines []string
	for _, c := range clis {
		if !c.GetFound() || !c.GetEnabled() {
			continue
		}
		lines = append(lines, formatRuntimeCatalogLine(c))
	}
	if len(lines) == 0 {
		return ""
	}
	return "Available Thread Worker Runtimes (for " + action + " cli / model / effort):\n" + strings.Join(lines, "\n")
}

func formatExistingThreadLine(sess *clefpb.Session, status string) string {
	mode := "read_only"
	switch sess.GetWorktreeMode() {
	case "worktree":
		mode = "worktree"
	case "linked":
		if sess.GetWorkspaceId() != "" {
			mode = "shared_workspace"
		}
	}
	parts := []string{
		"thread_id=" + sess.GetId(),
		"status=" + status,
		"mode=" + mode,
		"cli=" + cmp.Or(strings.TrimSpace(sess.GetToolId()), "auto"),
	}
	if branch := strings.TrimSpace(sess.GetBranch()); branch != "" {
		parts = append(parts, "branch="+branch)
	}
	return fmt.Sprintf("- [%s](solir://thread/%s) (%s)", cmp.Or(strings.TrimSpace(sess.GetTitle()), sess.GetId()), sess.GetId(), strings.Join(parts, ", "))
}

func ExistingProjectThreads(children []*clefpb.Session, action string, status func(string) string) string {
	if len(children) == 0 {
		return ""
	}
	slices.SortFunc(children, func(a, b *clefpb.Session) int {
		if cmp := strings.Compare(b.GetUpdatedAt(), a.GetUpdatedAt()); cmp != 0 {
			return cmp
		}
		return strings.Compare(b.GetId(), a.GetId())
	})
	if len(children) > existingThreadLimit {
		children = children[:existingThreadLimit]
	}
	lines := make([]string, 0, len(children))
	for _, ch := range children {
		lines = append(lines, formatExistingThreadLine(ch, status(ch.GetId())))
	}
	return "Existing Project Threads (pass thread_id to " + action + " to continue a compatible thread for related follow-up work instead of creating a duplicate):\n" + strings.Join(lines, "\n")
}

type ThreadView struct {
	ID           string `json:"id"`
	Title        string `json:"title"`
	CLI          string `json:"cli"`
	Model        string `json:"model,omitempty"`
	Effort       string `json:"effort,omitempty"`
	Branch       string `json:"branch"`
	WorktreePath string `json:"worktree_path"`
	WorktreeMode string `json:"worktree_mode"`
	Status       string `json:"status"`
	DiffSummary  string `json:"diff_summary"`
	DiffFiles    int32  `json:"diff_file_count"`
	Added        int32  `json:"added"`
	Deleted      int32  `json:"deleted"`
}

func ThreadViews(threads []*clefpb.SessionThread, scrub func(string) string) []ThreadView {
	views := make([]ThreadView, 0, len(threads))
	for _, th := range threads {
		views = append(views, ThreadView{
			ID: th.GetId(), Title: scrub(th.GetTitle()), CLI: scrub(th.GetCli()), Model: scrub(th.GetModel()), Effort: scrub(th.GetEffort()), Branch: scrub(th.GetBranch()),
			WorktreePath: scrub(th.GetWorktreePath()), WorktreeMode: th.GetWorktreeMode(), Status: th.GetStatus(),
			DiffSummary: scrub(th.GetDiffSummary()), DiffFiles: th.GetDiffFileCount(), Added: th.GetAdded(), Deleted: th.GetDeleted(),
		})
	}
	return views
}
