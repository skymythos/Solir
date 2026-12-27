package projects

import (
	"context"
	"errors"
	"net/url"
	"strings"
)

var errCommitUnavailable = errors.New("commit unavailable on this branch")

func CommitParent(ctx context.Context, dir, sha string) (string, error) {
	if !IsValidGitHexSHA(sha) {
		return "", errCommitUnavailable
	}
	ctx, cancel := reviewMetadataBudget.bind(ctx)
	defer cancel()
	if _, err := reviewGit(ctx, dir, nil, "merge-base", "--is-ancestor", sha, "HEAD"); err != nil {
		return "", errCommitUnavailable
	}
	line, err := reviewGit(ctx, dir, nil, "rev-list", "-1", "--parents", sha, "--")
	fields := strings.Fields(line)
	if err != nil || len(fields) == 0 || fields[0] != sha {
		return "", errCommitUnavailable
	}
	if len(fields) > 1 && IsValidGitHexSHA(fields[1]) {
		return fields[1], nil
	}
	empty, err := reviewGit(ctx, dir, []byte{}, "hash-object", "-t", "tree", "--stdin")
	return strings.TrimSpace(empty), err
}

func GitHubFile(ctx context.Context, originDir, dir, file string) (string, error) {
	if !sourcePathAllowed(file) {
		return "", errCommitUnavailable
	}
	ctx, cancel := reviewMetadataBudget.bind(ctx)
	defer cancel()
	origin, err := reviewGit(ctx, originDir, nil, "remote", "get-url", "origin")
	if err != nil {
		return "", errCommitUnavailable
	}
	repo, ok := GitHubRepository(origin)
	if !ok {
		return "", errCommitUnavailable
	}
	head, err := reviewGit(ctx, dir, nil, "rev-parse", "--verify", "HEAD")
	sha := strings.TrimSpace(head)
	if err != nil || !IsValidGitHexSHA(sha) {
		return "", errCommitUnavailable
	}
	raw, err := reviewGit(ctx, dir, nil, "--literal-pathspecs", "ls-tree", "-z", sha, "--", file)
	mode, name, ok := strings.Cut(raw, "\t")
	if err != nil || !ok || name != file+"\x00" || !strings.HasPrefix(mode, "100") {
		return "", errCommitUnavailable
	}
	u := url.URL{Scheme: "https", Host: "github.com", Path: "/" + repo + "/blob/" + sha + "/" + file}
	return u.String(), nil
}
