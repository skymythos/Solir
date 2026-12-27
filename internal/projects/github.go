package projects

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strings"
)

const maxGitHubResponseBytes = 8 << 20

const PullRequestOpen = "OPEN"

type GitHubCheckRun struct {
	Name       string
	Status     string
	Conclusion string
	DetailsURL string
}

type GitHubPRStatus struct {
	GHAvailable    bool
	HasPR          bool
	Number         int
	Title          string
	State          string
	URL            string
	HeadBranch     string
	HeadOID        string
	BaseOID        string
	BaseBranch     string
	Mergeable      string
	ReviewDecision string
	IsDraft        bool
	Checks         []GitHubCheckRun
	Detail         string
}

type rawGHPRView struct {
	Number            int                `json:"number"`
	Title             string             `json:"title"`
	State             string             `json:"state"`
	URL               string             `json:"url"`
	HeadRefName       string             `json:"headRefName"`
	HeadRefOID        string             `json:"headRefOid"`
	BaseRefOID        string             `json:"baseRefOid"`
	BaseRefName       string             `json:"baseRefName"`
	Mergeable         string             `json:"mergeable"`
	ReviewDecision    string             `json:"reviewDecision"`
	IsDraft           bool               `json:"isDraft"`
	StatusCheckRollup []rawGHCheckRollup `json:"statusCheckRollup"`
}

type rawGHCheckRollup struct {
	Name       string `json:"name"`
	Context    string `json:"context"`
	Status     string `json:"status"`
	State      string `json:"state"`
	Conclusion string `json:"conclusion"`
	DetailsURL string `json:"detailsUrl"`
	TargetURL  string `json:"targetUrl"`
}

var (
	ghLookPath = exec.LookPath
	ghExecFn   = runGHCLI
)

func InspectGitHubPR(ctx context.Context, dir string) (GitHubPRStatus, error) {
	cleanDir := strings.TrimSpace(dir)
	if cleanDir == "" {
		return GitHubPRStatus{}, errors.New("directory is required")
	}
	ghBin, err := ghLookPath("gh")
	if err != nil {
		return GitHubPRStatus{
			GHAvailable: false,
			Detail:      "gh CLI not found in PATH",
		}, nil
	}
	stdout, stderr, runErr := ghExecFn(
		ctx,
		ghBin,
		cleanDir,
		"pr", "view", "--json",
		"number,title,state,url,headRefName,baseRefName,mergeable,reviewDecision,isDraft,statusCheckRollup",
	)
	if runErr != nil {
		return classifyGHInspectFailure(stdout, stderr), nil
	}
	return parseGHPRViewJSON(stdout)
}

func CreateGitHubPR(ctx context.Context, dir, title, body, baseBranch string, draft bool) (GitHubPRStatus, error) {
	cleanDir := strings.TrimSpace(dir)
	if cleanDir == "" {
		return GitHubPRStatus{}, errors.New("directory is required")
	}
	cleanTitle := strings.TrimSpace(title)
	if cleanTitle == "" {
		return GitHubPRStatus{}, errors.New("PR title is required")
	}
	ghBin, err := ghLookPath("gh")
	if err != nil {
		return GitHubPRStatus{GHAvailable: false}, errors.New("gh CLI not found in PATH")
	}
	args, err := buildGHPRCreateArgs(cleanTitle, body, baseBranch, draft)
	if err != nil {
		return GitHubPRStatus{}, err
	}
	stdout, stderr, runErr := ghExecFn(ctx, ghBin, cleanDir, args...)
	if runErr != nil {
		detail := combineGHOutput(stdout, stderr)
		return GitHubPRStatus{}, fmt.Errorf("gh pr create failed (%w): %s", runErr, detail)
	}
	status, inspectErr := InspectGitHubPR(ctx, cleanDir)
	if inspectErr != nil {
		return GitHubPRStatus{}, inspectErr
	}
	if !status.HasPR {
		return fallbackCreatedPRStatus(cleanTitle, baseBranch, draft, stdout), nil
	}
	return status, nil
}

func buildGHPRCreateArgs(cleanTitle, body, baseBranch string, draft bool) ([]string, error) {
	args := []string{"pr", "create", "--title", cleanTitle, "--body", body}
	if cleanBase := strings.TrimSpace(baseBranch); cleanBase != "" {
		validated, err := validateGitRefName(cleanBase, "base_branch")
		if err != nil {
			return nil, err
		}
		args = append(args, "--base", validated)
	}
	if draft {
		args = append(args, "--draft")
	}
	return args, nil
}

func fallbackCreatedPRStatus(title, baseBranch string, draft bool, stdout string) GitHubPRStatus {
	trimmed := strings.TrimSpace(stdout)
	return GitHubPRStatus{
		GHAvailable: true,
		HasPR:       true,
		Title:       title,
		State:       PullRequestOpen,
		URL:         extractFirstHTTPURL(trimmed),
		BaseBranch:  strings.TrimSpace(baseBranch),
		IsDraft:     draft,
		Detail:      trimmed,
	}
}

func parseGHPRViewJSON(raw string) (GitHubPRStatus, error) {
	var parsed rawGHPRView
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return GitHubPRStatus{}, fmt.Errorf("decode gh pr view json: %w", err)
	}
	checks := make([]GitHubCheckRun, 0, len(parsed.StatusCheckRollup))
	for _, item := range parsed.StatusCheckRollup {
		checks = append(checks, normalizeGHCheckRollup(item))
	}
	return GitHubPRStatus{
		GHAvailable:    true,
		HasPR:          parsed.Number > 0 || strings.TrimSpace(parsed.URL) != "",
		Number:         parsed.Number,
		Title:          parsed.Title,
		State:          parsed.State,
		URL:            parsed.URL,
		HeadBranch:     parsed.HeadRefName,
		HeadOID:        parsed.HeadRefOID,
		BaseOID:        parsed.BaseRefOID,
		BaseBranch:     parsed.BaseRefName,
		Mergeable:      parsed.Mergeable,
		ReviewDecision: parsed.ReviewDecision,
		IsDraft:        parsed.IsDraft,
		Checks:         checks,
	}, nil
}

func normalizeGHCheckRollup(item rawGHCheckRollup) GitHubCheckRun {
	name := strings.TrimSpace(item.Name)
	if name == "" {
		name = strings.TrimSpace(item.Context)
	}
	status := strings.TrimSpace(item.Status)
	if status == "" {
		status = strings.TrimSpace(item.State)
	}
	detailsURL := strings.TrimSpace(item.DetailsURL)
	if detailsURL == "" {
		detailsURL = strings.TrimSpace(item.TargetURL)
	}
	return GitHubCheckRun{
		Name:       name,
		Status:     status,
		Conclusion: strings.TrimSpace(item.Conclusion),
		DetailsURL: detailsURL,
	}
}

func classifyGHInspectFailure(stdout, stderr string) GitHubPRStatus {
	detail := combineGHOutput(stdout, stderr)
	lower := strings.ToLower(detail)
	if isGHUnauthenticatedDetail(lower) {
		return GitHubPRStatus{
			GHAvailable: false,
			HasPR:       false,
			Detail:      detail,
		}
	}
	return GitHubPRStatus{
		GHAvailable: true,
		HasPR:       false,
		Detail:      detail,
	}
}

func isGHUnauthenticatedDetail(lower string) bool {
	markers := []string{
		"gh auth login",
		"not logged into",
		"no oauth token",
		"authentication required",
		"token in default is invalid",
	}
	for _, m := range markers {
		if strings.Contains(lower, m) {
			return true
		}
	}
	return false
}

func combineGHOutput(stdout, stderr string) string {
	sErr := strings.TrimSpace(stderr)
	if sErr != "" {
		return sErr
	}
	return strings.TrimSpace(stdout)
}

func extractFirstHTTPURL(raw string) string {
	for token := range strings.FieldsSeq(raw) {
		if strings.HasPrefix(token, "https://") || strings.HasPrefix(token, "http://") {
			return token
		}
	}
	return ""
}

func runGHCLI(ctx context.Context, ghBin, dir string, args ...string) (string, string, error) {
	cmd := exec.CommandContext(ctx, ghBin, args...)
	cmd.Dir = dir
	var stdout apiBuffer
	var stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.buffer.String(), stderr.String(), err
}

type apiBuffer struct {
	buffer bytes.Buffer
}

func (w *apiBuffer) Write(data []byte) (int, error) {
	if w.buffer.Len()+len(data) > maxGitHubResponseBytes {
		return 0, errors.New("GitHub response exceeded the size limit")
	}
	return w.buffer.Write(data)
}

func (cli PullRequestCLI) GraphQL(ctx context.Context, dir string, input []byte) ([]byte, error) {
	cmd := exec.CommandContext(ctx, cli.bin, "api", "graphql", "--hostname", "github.com", "--input", "-")
	cmd.Dir = dir
	cmd.Stdin = bytes.NewReader(input)
	var stdout apiBuffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	return stdout.buffer.Bytes(), nil
}

type PullRequestCLI struct{ bin string }

func FindPullRequestCLI() (PullRequestCLI, error) {
	bin, err := ghLookPath("gh")
	return PullRequestCLI{bin: bin}, err
}

func (cli PullRequestCLI) Fetch(ctx context.Context, dir, endpoint string) (string, error) {
	if !strings.HasPrefix(endpoint, "repos/") {
		return "", errors.New("expected a repository API endpoint")
	}
	out, _, err := ghExecFn(ctx, cli.bin, dir, "api", "--hostname", "github.com", "--method", "GET", endpoint)
	return out, err
}

func (cli PullRequestCLI) View(ctx context.Context, dir, repo, branch string) (GitHubPRStatus, error) {
	out, stderr, err := ghExecFn(ctx, cli.bin, dir, "pr", "view", "--repo", "github.com/"+repo, "--json", "number,title,state,url,headRefName,headRefOid,baseRefName,baseRefOid,mergeable,reviewDecision,isDraft,statusCheckRollup", "--", branch)
	if err != nil {
		if strings.Contains(strings.ToLower(stderr), "no pull requests found") {
			return GitHubPRStatus{GHAvailable: true, HeadBranch: branch}, nil
		}
		return GitHubPRStatus{}, errors.New("verify GitHub CLI access to this repository")
	}
	return parseGHPRViewJSON(out)
}

var githubRemote = regexp.MustCompile(`^(?:git@github\.com:|https://github\.com/|ssh://git@github\.com/)([a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+)$`)

func GitHubRepository(origin string) (string, bool) {
	parts := githubRemote.FindStringSubmatch(strings.TrimSuffix(strings.TrimSpace(origin), ".git"))
	if len(parts) != 2 || strings.Contains(parts[1], "..") {
		return "", false
	}
	return parts[1], true
}
