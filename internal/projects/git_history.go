package projects

import (
	"context"
	"fmt"
	"iter"
	"strconv"
	"strings"
)

func validateOptionalStashRef(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if strings.HasPrefix(trimmed, "-") || !strings.HasPrefix(trimmed, "stash@{") || !strings.HasSuffix(trimmed, "}") {
		return "", fmt.Errorf("invalid stash ref %q", raw)
	}
	inner := trimmed[len("stash@{") : len(trimmed)-1]
	if _, err := strconv.Atoi(inner); err != nil {
		return "", fmt.Errorf("invalid stash ref %q", raw)
	}
	return trimmed, nil
}

func gitRows(out string, columns int) iter.Seq[[]string] {
	return func(yield func([]string) bool) {
		for line := range strings.SplitSeq(out, "\n") {
			parts := strings.Split(strings.TrimSuffix(line, "\r"), "\x1f")
			if len(parts) >= columns && !yield(parts) {
				return
			}
		}
	}
}

func listGitStashesResult(ctx context.Context, dir, detail string) (GitStashResult, error) {
	out, err := RunGit(ctx, dir, "stash", "list", "--format=%gd\x1f%gs\x1f%aI")
	if err != nil {
		return GitStashResult{}, wrapGitErr("git stash list", out, err)
	}
	entries := make([]GitStashEntry, 0)
	for parts := range gitRows(out, 3) {
		entries = append(entries, GitStashEntry{
			Ref:       strings.TrimSpace(parts[0]),
			Message:   strings.TrimSpace(parts[1]),
			CreatedAt: strings.TrimSpace(parts[2]),
		})
	}
	return GitStashResult{Entries: entries, Detail: detail}, nil
}

func pushGitStash(ctx context.Context, dir, message string) (GitStashResult, error) {
	args := []string{"stash", "push", "-u"}
	if msg := strings.TrimSpace(message); msg != "" {
		args = append(args, "-m", msg)
	}
	out, err := RunGit(ctx, dir, args...)
	if err != nil {
		return GitStashResult{}, wrapGitErr("git stash push", out, err)
	}
	return listGitStashesResult(ctx, dir, strings.TrimSpace(out))
}

func applyOrDropGitStash(ctx context.Context, dir, subcmd, ref string) (GitStashResult, error) {
	cleanRef, err := validateOptionalStashRef(ref)
	if err != nil {
		return GitStashResult{}, err
	}
	args := []string{"stash", subcmd}
	if cleanRef != "" {
		args = append(args, cleanRef)
	}
	out, runErr := RunGit(ctx, dir, args...)
	if runErr != nil {
		return GitStashResult{}, wrapGitErr("git stash "+subcmd, out, runErr)
	}
	return listGitStashesResult(ctx, dir, strings.TrimSpace(out))
}

func readGitCommitLog(ctx context.Context, dir string, limit int) (GitLogAndSyncResult, error) {
	if !hasGitHEAD(ctx, dir) {
		return GitLogAndSyncResult{Commits: []GitCommitEntry{}, Detail: "no commits yet"}, nil
	}
	bounded := clampGitLogLimit(limit)
	out, err := RunGit(ctx, dir, "log", "-n", strconv.Itoa(bounded), "--format=%H\x1f%h\x1f%s\x1f%an\x1f%aI")
	if err != nil {
		return GitLogAndSyncResult{}, wrapGitErr("git log", out, err)
	}
	commits := make([]GitCommitEntry, 0)
	for parts := range gitRows(out, 5) {
		commits = append(commits, GitCommitEntry{
			SHA:        parts[0],
			ShortSHA:   parts[1],
			Subject:    parts[2],
			Author:     parts[3],
			AuthoredAt: parts[4],
		})
	}
	return GitLogAndSyncResult{Commits: commits}, nil
}

func clampGitLogLimit(limit int) int {
	if limit <= 0 {
		return defaultGitLogLimit
	}
	if limit > maxGitLogLimit {
		return maxGitLogLimit
	}
	return limit
}

func runGitSyncCommand(ctx context.Context, dir, command string, args ...string) (GitLogAndSyncResult, error) {
	out, err := RunGit(ctx, dir, append([]string{command}, args...)...)
	if err != nil {
		return GitLogAndSyncResult{}, wrapGitErr("git "+command, out, err)
	}
	detail := strings.TrimSpace(out)
	if detail == "" {
		detail = fmt.Sprintf("git %s completed", command)
	}
	return GitLogAndSyncResult{Detail: detail}, nil
}
