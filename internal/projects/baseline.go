package projects

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

type WorkspaceBaseline struct {
	Status      GitStatusResult
	Revision    string
	Sparse      bool
	FileDigests map[string]string
	tracked     []string
	indexDigest [32]byte
}

type baselineRecord struct {
	Source      GitStatusResult
	Revision    string
	IndexSHA256 string
	Mode        string
	Untracked   []string
	Branch      string
	Commit      string
	Sparse      bool              `json:"Sparse,omitempty"`
	FileDigests map[string]string `json:"FileDigests,omitempty"`
}

func VerifyBaseline(dir, revision, branch, commit string) error {
	name := filepath.Join(dir, ".git", "solir-baseline.json")
	info, err := os.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return errors.New("missing workspace baseline")
	}
	data, err := os.ReadFile(name)
	if err != nil {
		return err
	}
	var record baselineRecord
	if err := json.Unmarshal(data, &record); err != nil {
		return err
	}
	if record.Revision != revision || record.Branch != branch || record.Commit != commit {
		return errors.New("workspace baseline belongs to another thread")
	}
	return nil
}

func SourceRoot(ctx context.Context, dir string) (string, error) {
	canonical, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", err
	}
	if !filepath.IsAbs(canonical) {
		return "", errors.New("project root must be absolute")
	}
	info, err := os.Stat(canonical)
	if err != nil || !info.IsDir() {
		return "", errors.New("project is not a directory")
	}
	out, err := gitCommand(ctx, canonical, "rev-parse", "--show-toplevel").Output()
	if err != nil {
		return canonical, nil
	}
	return filepath.EvalSymlinks(strings.TrimSuffix(string(out), "\n"))
}

func InspectBaseline(ctx context.Context, dir string) (WorkspaceBaseline, error) {
	root, err := SourceRoot(ctx, dir)
	if err != nil {
		return WorkspaceBaseline{}, err
	}
	if root != dir {
		return WorkspaceBaseline{}, errors.New("project root changed; reopen the project")
	}
	if _, gitStatErr := os.Lstat(filepath.Join(dir, ".git")); errors.Is(gitStatErr, fs.ErrNotExist) {
		return inspectSparseDirectoryBaseline(ctx, dir)
	}
	out, err := gitCommand(ctx, dir, "status", "--porcelain=v2", "--branch", "--untracked-files=all", "--no-renames", "-z").Output()
	if err != nil {
		return WorkspaceBaseline{}, errors.New("project requires a local Git repository")
	}
	status, err := parseBaselineStatus(string(out))
	if err != nil {
		return WorkspaceBaseline{}, err
	}
	indexed, err := gitCommand(ctx, dir, "ls-files", "--stage", "-z").Output()
	if err != nil {
		return WorkspaceBaseline{}, fmt.Errorf("read tracked files: %w", err)
	}
	tracked, err := indexedPaths(string(indexed))
	if err != nil {
		return WorkspaceBaseline{}, err
	}
	status.Files = slices.DeleteFunc(status.Files, func(f GitFileStatus) bool {
		if !f.Untracked {
			return false
		}
		info, e := os.Lstat(filepath.Join(dir, f.Path))
		return e == nil && !info.Mode().IsRegular()
	})
	digest := sha256.New()
	if _, err := fmt.Fprintf(digest, "%q\x00%s\x00%s\x00%s", dir, status.HeadSHA, status.Branch, indexed); err != nil {
		return WorkspaceBaseline{}, err
	}
	if err := digestBaseline(ctx, digest, dir, tracked, status.Files); err != nil {
		return WorkspaceBaseline{}, err
	}
	return WorkspaceBaseline{Status: status, Revision: hex.EncodeToString(digest.Sum(nil)), tracked: tracked, indexDigest: sha256.Sum256(indexed)}, nil
}

func parseBaselineStatus(raw string) (GitStatusResult, error) {
	status := GitStatusResult{IsGitRepo: true}
	for rec := range strings.SplitSeq(raw, "\x00") {
		if rec == "" {
			continue
		}
		if strings.HasPrefix(rec, "# ") {
			applyPorcelainHeader(&status, rec)
			continue
		}
		entry, ok := parsePorcelainEntry(rec)
		if !ok || entry.Conflicted {
			return GitStatusResult{}, errors.New("resolve conflicts before creating an isolated workspace")
		}
		if sourcePathAllowed(entry.Path) {
			status.Files = append(status.Files, entry)
		}
	}
	if status.HeadSHA == "" || status.Branch == "" || status.Branch == "(detached)" {
		return GitStatusResult{}, errors.New("check out a local branch with a first commit before editing")
	}
	return status, nil
}

func SourcePathAllowed(path string) bool {
	return sourcePathAllowed(path)
}

func sourcePathAllowed(path string) bool {
	if !filepath.IsLocal(path) || filepath.Clean(path) != path || strings.ContainsAny(path, "\x00\r\n\\") {
		return false
	}
	for seg := range strings.SplitSeq(strings.ToLower(path), "/") {
		if slices.Contains([]string{".git", ".ssh", ".gnupg", ".aws", ".kube"}, seg) || protectedFileName(seg) {
			return false
		}
	}
	return true
}

func indexedPaths(raw string) ([]string, error) {
	var paths []string
	for record := range strings.SplitSeq(raw, "\x00") {
		if record == "" {
			continue
		}
		info, path, found := strings.Cut(record, "\t")
		if !found {
			return nil, errors.New("invalid Git index record")
		}
		if !sourcePathAllowed(path) {
			continue
		}
		if !strings.HasPrefix(info, "100") {
			return nil, fmt.Errorf("unsupported symbolic link or submodule: %q", path)
		}
		paths = append(paths, path)
	}
	return paths, nil
}

func digestBaseline(ctx context.Context, digest hash.Hash, dir string, tracked []string, files []GitFileStatus) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	for _, p := range tracked {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := readSource(root, p, digest, nil); err != nil {
			return err
		}
	}
	for _, entry := range files {
		if !entry.Untracked {
			continue
		}
		if _, err := fmt.Fprintf(digest, "untracked %q\x00", entry.Path); err != nil {
			return err
		}
		if err := readSource(root, entry.Path, digest, nil); err != nil {
			return err
		}
	}
	return nil
}

func readSource(root *os.Root, name string, digest hash.Hash, dest *os.Root) error {
	info, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		if digest == nil {
			return nil
		}
		_, err = fmt.Fprintf(digest, "deleted %q\x00", name)
		return err
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("unsupported workspace entry: %q", name)
	}
	abs := filepath.Join(root.Name(), name)
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil || resolved != abs {
		return fmt.Errorf("workspace entry changed or traverses a symbolic link: %q", name)
	}
	file, err := root.Open(name)
	if err != nil {
		return err
	}
	defer func() { _ = file.Close() }()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(opened, info) {
		return fmt.Errorf("workspace file changed: %q", name)
	}
	if digest != nil {
		return digestFile(digest, name, file, info)
	}
	if dest == nil {
		return errors.New("missing workspace destination")
	}

	return writeBaselineFile(dest, name, file, info.Mode()&0o111 != 0, info.Size())
}

func writeBaselineFile(dest *os.Root, name string, reader io.Reader, execBit bool, size int64) error {
	if err := dest.MkdirAll(filepath.Dir(name), 0700); err != nil {
		return err
	}
	mode := fs.FileMode(0600)
	if execBit {
		mode = 0700
	}
	file, err := dest.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	if _, err := io.CopyN(file, reader, size); err != nil {
		return errors.Join(err, file.Close())
	}
	return file.Close()
}

func (b WorkspaceBaseline) Materialize(ctx context.Context, dir, dest, mode, branch string, selected []string) (string, error) {
	if b.Revision == "" {
		return "", errors.New("workspace inspection required")
	}
	target, err := os.OpenRoot(dest)
	if err != nil {
		return "", err
	}
	defer func() { _ = target.Close() }()
	if b.Sparse {
		return b.materializeAndCommitSparse(ctx, dir, dest, target, mode, branch, selected)
	}
	switch mode {
	case "head":
		if len(selected) > 0 {
			return "", errors.New("HEAD cannot include untracked files")
		}
		err = materializeHead(ctx, dir, b.Status.HeadSHA, target)
	case "current":
		err = b.materializeCurrent(ctx, dir, target, selected)
	default:
		return "", errors.New("choose a workspace baseline before editing")
	}
	if err != nil {
		return "", err
	}
	return verifyAndWriteMaterializedBaseline(
		ctx,
		dir,
		dest,
		branch,
		target,
		func(next WorkspaceBaseline) bool { return b.Revision == next.Revision },
		func(sha string) baselineRecord {
			return baselineRecord{
				Source:      b.Status,
				Revision:    b.Revision,
				IndexSHA256: hex.EncodeToString(b.indexDigest[:]),
				Mode:        mode,
				Untracked:   selected,
				Branch:      branch,
				Commit:      sha,
			}
		},
	)
}

func verifyAndWriteMaterializedBaseline(
	ctx context.Context,
	dir, dest, branch string,
	target *os.Root,
	valid func(WorkspaceBaseline) bool,
	buildRecord func(commit string) baselineRecord,
) (string, error) {
	next, err := InspectBaseline(ctx, dir)
	if err != nil {
		return "", err
	}
	if !valid(next) {
		return "", errors.New("workspace changed during preparation; review the baseline again")
	}
	sha, err := commitPrivateBaseline(ctx, dest, branch)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(buildRecord(sha))
	if err != nil {
		return "", err
	}
	return sha, target.WriteFile(".git/solir-baseline.json", data, 0600)
}

func (b WorkspaceBaseline) materializeCurrent(ctx context.Context, dir string, target *os.Root, selected []string) error {
	allowed := make(map[string]bool)
	for _, row := range b.Status.Files {
		if row.Untracked {
			allowed[row.Path] = true
		}
	}
	for _, name := range selected {
		if !allowed[name] {
			return fmt.Errorf("not a selectable untracked file: %q", name)
		}
		delete(allowed, name)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	for _, name := range slices.Concat(b.tracked, selected) {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := readSource(root, name, nil, target); err != nil {
			return err
		}
	}
	return nil
}

type treeEntry struct {
	path       string
	oid        string
	executable bool
}

func committedFiles(ctx context.Context, dir, head string) ([]treeEntry, error) {
	out, err := gitCommand(ctx, dir, "ls-tree", "-r", "-z", head).Output()
	if err != nil {
		return nil, err
	}
	var files []treeEntry
	for record := range strings.SplitSeq(string(out), "\x00") {
		if record == "" {
			continue
		}
		header, path, ok := strings.Cut(record, "\t")
		fields := strings.Fields(header)
		if !ok || len(fields) != 3 {
			return nil, errors.New("invalid Git tree entry")
		}
		if !sourcePathAllowed(path) {
			continue
		}
		if fields[0] != "100644" && fields[0] != "100755" {
			return nil, fmt.Errorf("unsupported symbolic link or submodule: %q", path)
		}
		files = append(files, treeEntry{path: path, oid: fields[2], executable: fields[0] == "100755"})
	}
	return files, nil
}

func materializeHead(ctx context.Context, dir, head string, target *os.Root) error {
	files, err := committedFiles(ctx, dir, head)
	if err != nil {
		return err
	}
	var ids strings.Builder
	for _, file := range files {
		ids.WriteString(file.oid + "\n")
	}
	cmd := gitCommand(ctx, dir, "cat-file", "--batch")
	cmd.Stdin = strings.NewReader(ids.String())
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer func() { _ = pipe.Close() }()
	if err := cmd.Start(); err != nil {
		return err
	}
	reader := bufio.NewReader(pipe)
	for _, file := range files {
		if err := writeCommittedFile(target, file, reader); err != nil {
			return errors.Join(err, pipe.Close(), cmd.Wait())
		}
	}
	return cmd.Wait()
}

func writeCommittedFile(target *os.Root, file treeEntry, reader *bufio.Reader) error {
	header, err := reader.ReadString('\n')
	if err != nil {
		return err
	}
	fields := strings.Fields(header)
	if len(fields) != 3 || fields[0] != file.oid || fields[1] != "blob" {
		return errors.New("unexpected Git object")
	}
	size, err := strconv.ParseInt(fields[2], 10, 64)
	if err != nil || size < 0 {
		return errors.New("invalid Git object length")
	}
	if err := writeBaselineFile(target, file.path, reader, file.executable, size); err != nil {
		return err
	}
	sep, err := reader.ReadByte()
	if err != nil || sep != '\n' {
		return errors.New("incomplete Git object")
	}
	return nil
}

func commitPrivateBaseline(ctx context.Context, dir, branch string) (string, error) {
	commands := [][]string{
		{"init", "--quiet", "--template=", "--initial-branch=" + branch},
		{"-c", "core.autocrlf=false", "add", "--force", "--", "."},
		{"-c", "user.name=Solir", "-c", "user.email=solir@local", "commit", "--no-gpg-sign", "--allow-empty", "--quiet", "-m", "chore: capture approved workspace baseline"},
	}
	for _, args := range commands {
		if out, err := RunGit(ctx, dir, args...); err != nil {
			return "", wrapGitErr("create isolated baseline", out, err)
		}
	}
	sha := ResolveGitHead(ctx, dir)
	if sha == "" {
		return "", errors.New("missing isolated baseline")
	}
	return sha, nil
}

func protectedFileName(seg string) bool {
	return strings.HasPrefix(seg, ".env") || strings.HasPrefix(seg, "id_rsa") || strings.HasPrefix(seg, "id_ed25519") || slices.Contains([]string{".pem", ".key", ".p12", ".pfx"}, filepath.Ext(seg))
}

func digestFile(digest hash.Hash, name string, file *os.File, info fs.FileInfo) error {
	if _, err := fmt.Fprintf(digest, "%q %d %d\x00", name, info.Mode(), info.Size()); err != nil {
		return err
	}
	sum := sha256.New()
	if _, err := io.Copy(sum, file); err != nil {
		return err
	}
	_, err := digest.Write(sum.Sum(nil))
	return err
}
