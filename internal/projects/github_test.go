package projects

import (
	"context"
	"errors"
	"slices"
	"testing"
)

func stubGHCLI(
	t *testing.T,
	lookPath func(string) (string, error),
	execFn func(context.Context, string, string, ...string) (string, string, error),
) {
	t.Helper()
	origLook := ghLookPath
	origExec := ghExecFn
	ghLookPath = lookPath
	ghExecFn = execFn
	t.Cleanup(func() {
		ghLookPath = origLook
		ghExecFn = origExec
	})
}

func TestInspectGitHubPRMissingAndUnauthenticatedAndNoPR(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	stubGHCLI(t, func(string) (string, error) {
		return "", errors.New("not found")
	}, runGHCLI)
	missing, err := InspectGitHubPR(ctx, dir)
	if err != nil {
		t.Fatalf("InspectGitHubPR missing: %v", err)
	}
	if missing.GHAvailable || missing.HasPR {
		t.Fatalf("expected GHAvailable=false when gh missing, got %+v", missing)
	}

	stubGHCLI(t, func(string) (string, error) {
		return "/usr/local/bin/gh", nil
	}, func(_ context.Context, _, _ string, _ ...string) (string, string, error) {
		return "", "To get started with GitHub CLI, please run:  gh auth login", errors.New("exit status 4")
	})
	unauth, err := InspectGitHubPR(ctx, dir)
	if err != nil {
		t.Fatalf("InspectGitHubPR unauth: %v", err)
	}
	if unauth.GHAvailable || unauth.HasPR {
		t.Fatalf("expected GHAvailable=false when unauthenticated, got %+v", unauth)
	}

	stubGHCLI(t, func(string) (string, error) {
		return "/usr/local/bin/gh", nil
	}, func(_ context.Context, _, _ string, _ ...string) (string, string, error) {
		return "", "no pull requests found for branch \"feat/demo\"", errors.New("exit status 1")
	})
	noPR, err := InspectGitHubPR(ctx, dir)
	if err != nil {
		t.Fatalf("InspectGitHubPR no pr: %v", err)
	}
	if !noPR.GHAvailable || noPR.HasPR {
		t.Fatalf("expected GHAvailable=true HasPR=false, got %+v", noPR)
	}
}

func TestInspectAndCreateGitHubPRParsesChecksAndValidatesTitle(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	if _, err := CreateGitHubPR(ctx, dir, "   ", "", "", false); err == nil {
		t.Fatalf("expected error on empty PR title")
	}

	prJSON := `{
		"number": 42,
		"title": "feat(wave2b): git and ports",
		"state": "OPEN",
		"url": "https://github.com/org/repo/pull/42",
		"headRefName": "feat/wave2b",
		"baseRefName": "main",
		"mergeable": "MERGEABLE",
		"reviewDecision": "APPROVED",
		"isDraft": true,
		"statusCheckRollup": [
			{"name": "go-test", "status": "COMPLETED", "conclusion": "SUCCESS", "detailsUrl": "https://ci/1"},
			{"context": "legacy/lint", "state": "PENDING", "targetUrl": "https://ci/2"}
		]
	}`

	var calls [][]string
	stubGHCLI(t, func(string) (string, error) {
		return "/usr/local/bin/gh", nil
	}, func(_ context.Context, _, _ string, args ...string) (string, string, error) {
		calls = append(calls, slices.Clone(args))
		if len(args) >= 2 && args[1] == "create" {
			return "https://github.com/org/repo/pull/42\n", "", nil
		}
		return prJSON, "", nil
	})

	created, err := CreateGitHubPR(ctx, dir, "feat(wave2b): git and ports", "body text", "main", true)
	if err != nil {
		t.Fatalf("CreateGitHubPR: %v", err)
	}
	if !created.GHAvailable || !created.HasPR || created.Number != 42 || !created.IsDraft {
		t.Fatalf("unexpected PR status: %+v", created)
	}
	if created.HeadBranch != "feat/wave2b" || created.BaseBranch != "main" || created.ReviewDecision != "APPROVED" {
		t.Fatalf("unexpected PR metadata: %+v", created)
	}
	if len(created.Checks) != 2 {
		t.Fatalf("expected 2 checks, got %+v", created.Checks)
	}
	if created.Checks[0].Name != "go-test" || created.Checks[0].Conclusion != "SUCCESS" {
		t.Fatalf("unexpected check 0: %+v", created.Checks[0])
	}
	if created.Checks[1].Name != "legacy/lint" || created.Checks[1].Status != "PENDING" || created.Checks[1].DetailsURL != "https://ci/2" {
		t.Fatalf("unexpected check 1: %+v", created.Checks[1])
	}
	if len(calls) != 2 || calls[0][1] != "create" || calls[1][1] != "view" {
		t.Fatalf("expected create followed by view, got calls=%v", calls)
	}
}

func TestPullRequestCLIBindsRepositoryAndBranch(t *testing.T) {
	const endpoint = "repos/example/repo/pulls/42/files?per_page=100"
	stubGHCLI(t, func(string) (string, error) { return "test-gh", nil }, func(_ context.Context, bin, dir string, args ...string) (string, string, error) {
		if bin != "test-gh" || dir != "checkout" {
			t.Fatalf("unexpected command %s in %s", bin, dir)
		}
		if slices.Equal(args, []string{"api", "--hostname", "github.com", "--method", "GET", endpoint}) {
			return "[]", "", nil
		}
		if len(args) != 8 || !slices.Equal(args[:5], []string{"pr", "view", "--repo", "github.com/example/repo", "--json"}) || args[6] != "--" || args[7] != "feature" {
			t.Fatalf("unbound query %v", args)
		}
		return `{"number":42,"state":"OPEN","url":"https://github.com/example/repo/pull/42","headRefName":"feature","headRefOid":"abc"}`, "", nil
	})
	cli, err := FindPullRequestCLI()
	if err != nil {
		t.Fatal(err)
	}
	status, err := cli.View(t.Context(), "checkout", "example/repo", "feature")
	if err != nil || !status.HasPR || status.Number != 42 || status.HeadOID != "abc" {
		t.Fatalf("unexpected status %#v: %v", status, err)
	}
	body, err := cli.Fetch(t.Context(), "checkout", endpoint)
	if err != nil || body != "[]" {
		t.Fatalf("unexpected files %q: %v", body, err)
	}
	if _, err = cli.Fetch(t.Context(), "checkout", "--input"); err == nil {
		t.Fatal("accepted a flag")
	}
}
