package projects

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"time"
)

var errCommitUnavailable = errors.New("commit unavailable on this branch")

func CommitParent(ctx context.Context, dir, sha string) (string, error) {
	if !isValidGitHexSHA(sha) {
		return "", errCommitUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if _, err := reviewGit(ctx, dir, nil, "merge-base", "--is-ancestor", sha, "HEAD"); err != nil {
		return "", errCommitUnavailable
	}
	line, err := reviewGit(ctx, dir, nil, "rev-list", "-1", "--parents", sha, "--")
	fields := strings.Fields(line)
	if err != nil || len(fields) == 0 || fields[0] != sha {
		return "", errCommitUnavailable
	}
	if len(fields) > 1 && isValidGitHexSHA(fields[1]) {
		return fields[1], nil
	}
	empty, err := reviewGit(ctx, dir, []byte{}, "hash-object", "-t", "tree", "--stdin")
	return strings.TrimSpace(empty), err
}

func GitHubFile(ctx context.Context, originDir, dir, file string) (string, error) {
	if !sourcePathAllowed(file) {
		return "", errCommitUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	origin, err := reviewGit(ctx, originDir, nil, "remote", "get-url", "origin")
	if err != nil {
		return "", errCommitUnavailable
	}
	parts := githubRemote.FindStringSubmatch(strings.TrimSuffix(strings.TrimSpace(origin), ".git"))
	if len(parts) != 2 || strings.Contains(parts[1], "..") {
		return "", errCommitUnavailable
	}
	head, err := reviewGit(ctx, dir, nil, "rev-parse", "--verify", "HEAD")
	sha := strings.TrimSpace(head)
	if err != nil || !isValidGitHexSHA(sha) {
		return "", errCommitUnavailable
	}
	raw, err := reviewGit(ctx, dir, nil, "--literal-pathspecs", "ls-tree", "-z", sha, "--", file)
	mode, name, ok := strings.Cut(raw, "\t")
	if err != nil || !ok || name != file+"\x00" || !strings.HasPrefix(mode, "100") {
		return "", errCommitUnavailable
	}
	u := url.URL{Scheme: "https", Host: "github.com", Path: "/" + parts[1] + "/blob/" + sha + "/" + file}
	return u.String(), nil
}
