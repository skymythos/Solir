package projects

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

const minAbbreviatedSHA = 7

const (
	ReviewStage   = "stage"
	ReviewUnstage = "unstage"
	ReviewDiscard = "discard"
)

type ReviewOptions struct {
	BeforeTree       string
	AfterTree        string
	Source           string
	BaseBranch       string
	IgnoreWhitespace bool
	FullContext      bool
	ContextPath      string
}

type Attribution struct {
	StartLine int
	Count     int
	CommitID  string
	Author    string
	Timestamp int64
	Summary   string
}

const reviewLimit = 6 << 20

var errReviewLimit = errors.New("review exceeds the preview limit")

type reviewOutput struct {
	data strings.Builder
}

func (out *reviewOutput) Write(p []byte) (int, error) {
	if out.data.Len()+len(p) > reviewLimit {
		return 0, errReviewLimit
	}
	return out.data.Write(p)
}

func reviewGit(ctx context.Context, dir string, input []byte, args ...string) (string, error) {
	var out reviewOutput
	cmd := gitCommand(ctx, dir, args...)
	cmd.Env = append(cmd.Env, "GIT_NO_LAZY_FETCH=1", "GIT_ALLOW_PROTOCOL=")
	cmd.Stdout = &out
	if input != nil {
		cmd.Stdin = bytes.NewReader(input)
	}
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("git review unavailable: %w", err)
	}
	return out.data.String(), nil
}

func reviewBase(ctx context.Context, dir string, opts ReviewOptions, sessionBase string) ([]string, error) {
	if opts.Source != "branch" && opts.BaseBranch != "" {
		return nil, errors.New("unexpected base branch")
	}
	switch opts.Source {
	case "turn":
		if !IsValidGitHexSHA(opts.BeforeTree) || !IsValidGitHexSHA(opts.AfterTree) {
			return nil, errors.New("turn snapshot is unavailable")
		}
		return []string{opts.BeforeTree, opts.AfterTree}, nil
	case "staged":
		return []string{"--cached"}, nil
	case "unstaged":
		return nil, nil
	case "session", "working":
		return workingBase(ctx, dir, opts.Source, sessionBase)
	case "branch":
		return branchRange(ctx, dir, opts.BaseBranch)
	}
	return nil, errors.New("unsupported review source")
}

func workingBase(ctx context.Context, dir, source, sessionBase string) ([]string, error) {
	if source == "session" && sessionBase != "" {
		if len(sessionBase) < minAbbreviatedSHA || strings.Trim(sessionBase, "abcdef0123456789") != "" {
			return nil, errors.New("invalid session base")
		}
		return []string{sessionBase}, nil
	}
	if hasGitHEAD(ctx, dir) {
		return []string{"HEAD"}, nil
	}
	empty, err := reviewGit(ctx, dir, []byte{}, "hash-object", "-t", "tree", "--stdin")
	if err != nil {
		return nil, err
	}
	return []string{strings.TrimSpace(empty)}, nil
}

func branchRange(ctx context.Context, dir, baseBranch string) ([]string, error) {
	name, err := validateGitRefName(baseBranch, "base branch")
	if err != nil {
		return nil, err
	}
	ref := "refs/heads/" + name
	if _, err = reviewGit(ctx, dir, nil, "check-ref-format", ref); err != nil {
		return nil, err
	}
	base, err := reviewGit(ctx, dir, nil, "merge-base", "HEAD", ref)
	if err != nil {
		return nil, err
	}
	return []string{strings.TrimSpace(base), "HEAD"}, nil
}

func (opts ReviewOptions) paths() []string {
	if opts.ContextPath == "" {
		return []string{"--"}
	}
	return []string{"--", opts.ContextPath}
}

func (opts ReviewOptions) diffArgs(refs []string) []string {
	args := []string{"--literal-pathspecs", "-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "--numstat", "-z", "--patch"}
	if opts.IgnoreWhitespace {
		args = append(args, "-w")
	}
	if opts.FullContext {
		args = append(args, "--unified=1000000")
	}
	return append(append(args, refs...), opts.paths()...)
}

func (opts ReviewOptions) usesWorkingFiles() bool {
	return opts.Source != "turn" && opts.Source != "branch" && opts.Source != "staged"
}

func (opts ReviewOptions) accepts(files []DiffFile) bool {
	return opts.ContextPath == "" || (len(files) == 1 && files[0].Path == opts.ContextPath)
}

func ReviewChanges(ctx context.Context, dir, sessionBase string, opts ReviewOptions) ([]DiffFile, error) {
	ctx, cancel := reviewContentBudget.bind(ctx)
	defer cancel()
	root, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return nil, err
	}
	if opts.ContextPath != "" && (!opts.FullContext || !sourcePathAllowed(opts.ContextPath)) {
		return nil, errors.New("invalid review context")
	}
	refs, err := reviewBase(ctx, root, opts, sessionBase)
	if err != nil {
		return nil, err
	}
	raw, err := reviewGit(ctx, root, nil, opts.diffArgs(refs)...)
	if err != nil {
		return nil, err
	}
	files := readReviewDiff(raw, opts.FullContext)
	if opts.usesWorkingFiles() {
		files, err = appendUntrackedReview(ctx, root, files, len(raw), opts)
		if err != nil {
			return nil, err
		}
	}
	if !opts.accepts(files) {
		return nil, errors.New("review context unavailable")
	}
	slices.SortFunc(files, func(a, b DiffFile) int { return strings.Compare(a.Path, b.Path) })
	return files, nil
}

func readReviewDiff(raw string, full bool) []DiffFile {
	stats, patch, ok := strings.Cut(raw, "\x00\x00")
	if !ok {
		return nil
	}
	patches := splitUnifiedDiff(patch)
	var files []DiffFile
	for line := range strings.SplitSeq(stats, "\x00") {
		fields := strings.SplitN(line, "\t", 3)
		if len(fields) != 3 || !sourcePathAllowed(fields[2]) {
			continue
		}
		path := fields[2]
		added, _ := strconv.Atoi(fields[0])
		deleted, _ := strconv.Atoi(fields[1])
		data := patches[path]
		if !full {
			data = truncateString(data, maxDiffBytes)
		}
		files = append(files, DiffFile{Path: path, Added: added, Deleted: deleted, Patch: data})
	}
	return files
}

func appendUntrackedReview(ctx context.Context, dir string, files []DiffFile, used int, opts ReviewOptions) ([]DiffFile, error) {
	args := []string{"--literal-pathspecs", "ls-files", "-z", "--others", "--exclude-standard"}
	list, err := reviewGit(ctx, dir, nil, append(args, opts.paths()...)...)
	if err != nil {
		return nil, err
	}
	for path := range strings.SplitSeq(list, "\x00") {
		if path == "" || !sourcePathAllowed(path) {
			continue
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		patch, added := readUntrackedPreview(dir, path, opts.FullContext)
		if !opts.FullContext {
			patch = truncateString(patch, maxDiffBytes)
		}
		used += len(patch) + len(path) + 32
		if used > reviewLimit {
			return nil, errReviewLimit
		}
		files = append(files, DiffFile{Path: path, Added: added, Patch: patch})
	}
	return files, nil
}

func FileAttribution(ctx context.Context, dir, path string, contents []byte) ([]Attribution, error) {
	paths, err := validateGitRelPaths(dir, []string{path})
	if err != nil {
		return nil, err
	}
	ctx, cancel := reviewContentBudget.bind(ctx)
	defer cancel()
	out, err := reviewGit(ctx, dir, contents, "--literal-pathspecs", "blame", "--incremental", "--no-textconv", "--contents", "-", "--", paths[0])
	if err != nil {
		return nil, err
	}
	return parseAttribution(out)
}

func parseAttribution(raw string) ([]Attribution, error) {
	var spans []Attribution
	seen := map[string]Attribution{}
	var span Attribution
	for line := range strings.SplitSeq(raw, "\n") {
		if line == "" {
			continue
		}
		if span.CommitID == "" {
			fields := strings.Fields(line)
			if len(fields) != 4 {
				return nil, errors.New("invalid blame span")
			}
			span = seen[fields[0]]
			span.CommitID = fields[0]
			span.StartLine, _ = strconv.Atoi(fields[2])
			span.Count, _ = strconv.Atoi(fields[3])
			if span.StartLine < 1 || span.Count < 1 {
				return nil, errors.New("invalid blame range")
			}
			continue
		}
		key, value, _ := strings.Cut(line, " ")
		switch key {
		case "author":
			span.Author = value
		case "author-time":
			span.Timestamp, _ = strconv.ParseInt(value, 10, 64)
		case "summary":
			span.Summary = truncateString(value, 512)
		case "filename":
			seen[span.CommitID] = span
			spans = append(spans, span)
			span = Attribution{}
		}
	}
	slices.SortFunc(spans, func(a, b Attribution) int { return a.StartLine - b.StartLine })
	return spans, nil
}

type HunkAction struct {
	Action string
	Path   string
	Patch  string
}

func ChangeHunk(ctx context.Context, dir string, action HunkAction) error {
	root, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return err
	}
	paths, err := validateGitRelPaths(root, []string{action.Path})
	if err != nil {
		return err
	}
	if action.Path != paths[0] || action.Patch == "" || len(action.Patch) > maxDiffBytes {
		return errors.New("invalid hunk")
	}
	args := []string{"--literal-pathspecs", "-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/"}
	apply := []string{"apply", "--whitespace=nowarn"}
	switch action.Action {
	case ReviewStage:
		apply = append(apply, "--cached")
	case ReviewUnstage:
		args = append(args, "--cached")
		apply = append(apply, "--cached", "--reverse")
	case ReviewDiscard:
		apply = append(apply, "--reverse")
	default:
		return errors.New("unknown hunk operation")
	}
	ctx, cancel := reviewContentBudget.bind(ctx)
	defer cancel()
	current, err := reviewGit(ctx, root, nil, append(args, "--", action.Path)...)
	if err != nil {
		return err
	}
	if !matchesHunk(current, action.Patch) {
		return errors.New("hunk has changed, refresh the diff")
	}
	_, err = reviewGit(ctx, root, []byte(action.Patch), append(apply, "-")...)
	return err
}

func matchesHunk(current, patch string) bool {
	head, hunks, ok := strings.Cut(current, "\n@@ ")
	if !ok || !strings.Contains(head, "\n--- a/") || !strings.Contains(head, "\n+++ b/") || strings.Contains(head, "\nold mode ") {
		return false
	}
	expected, found := strings.CutPrefix(patch, head+"\n@@ ")
	if !found {
		return false
	}
	for {
		first, rest, more := strings.Cut(hunks, "\n@@ ")
		if !more {
			return first == expected
		}
		if first+"\n" == expected {
			return true
		}
		hunks = rest
	}
}

func MarkGeneratedChanges(ctx context.Context, dir string, files []DiffFile) {
	if len(files) == 0 {
		return
	}
	var paths bytes.Buffer
	for _, file := range files {
		if strings.ContainsRune(file.Path, 0) || paths.Len()+len(file.Path) >= reviewLimit {
			return
		}
		paths.WriteString(file.Path)
		paths.WriteByte(0)
	}
	bounded, cancel := generatedDiffBudget.bind(ctx)
	defer cancel()
	raw, err := reviewGit(bounded, dir, paths.Bytes(), "check-attr", "-z", "--stdin", "linguist-generated")
	if err != nil {
		return
	}
	fields := strings.SplitN(raw, "\x00", 3*len(files)+2)
	if len(fields) != 3*len(files)+1 {
		return
	}
	for i := range files {
		if fields[3*i] != files[i].Path || fields[3*i+1] != "linguist-generated" {
			continue
		}
		val := fields[3*i+2]
		files[i].Generated = val == "set" || val == "true"
	}
}
