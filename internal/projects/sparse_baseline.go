package projects

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const (
	maxSparseSingleFileBytes = 8 << 20
	maxSparseTotalBytes      = 64 << 20
	maxSparseFileCount       = 2000
	maxSparseWalkDepth       = 8
	sparseBaselineBudgetErr  = "directory exceeds sparse workspace budget (64 MiB or 2000 files); initialize Git or open a subdirectory"
)

type SparseBaselineInfo struct {
	Revision    string
	Branch      string
	Commit      string
	FileDigests map[string]string
}

type sparseScanState struct {
	root       *os.Root
	dir        string
	digests    map[string]string
	tracked    []string
	totalBytes int64
}

type sparseDirEntry struct {
	rel   string
	depth int
}

type sparseFileMutation struct {
	path   string
	data   []byte
	perm   fs.FileMode
	delete bool
}

func isSkippedSparseDirName(name string) bool {
	switch strings.ToLower(name) {
	case "node_modules", "target", "dist", "build", "out", "vendor",
		".venv", "venv", "__pycache__", ".gradle", ".next", ".nuxt",
		".turbo", ".cache", ".parcel-cache", ".pytest_cache", ".mypy_cache",
		".codegraph", ".playwright-cli", "pods", "deriveddata", ".build", "coverage":
		return true
	default:
		return false
	}
}

func sparseBranchLabel(dir string) string {
	base := filepath.Base(dir)
	if base == "" || base == "." || base == string(filepath.Separator) {
		return "workspace"
	}
	return base
}

func writeSparseDigestField(h io.Writer, value string) {
	if _, err := io.WriteString(h, value); err != nil {
		return
	}
}

func computeSparseRevision(dir string, digests map[string]string) string {
	h := sha256.New()
	writeSparseDigestField(h, fmt.Sprintf("sparse\x00%q\x00", dir))
	paths := slices.Sorted(maps.Keys(digests))
	for _, p := range paths {
		writeSparseDigestField(h, fmt.Sprintf("%q\x00%s\x00", p, digests[p]))
	}
	return hex.EncodeToString(h.Sum(nil))
}

func regularFileSHA256AndMode(root *os.Root, baseDir, rel string) (string, fs.FileMode, error) {
	info, err := root.Lstat(rel)
	if err != nil {
		return "", 0, err
	}
	if !info.Mode().IsRegular() {
		return "", 0, fmt.Errorf("not a regular file: %q", rel)
	}
	abs := filepath.Join(baseDir, rel)
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil || resolved != abs {
		return "", 0, fmt.Errorf("file changed or traverses symbolic link: %q", rel)
	}
	file, err := root.Open(rel)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = file.Close() }()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(opened, info) {
		return "", 0, fmt.Errorf("file changed while reading: %q", rel)
	}
	sum := sha256.New()
	if _, err := io.Copy(sum, file); err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(sum.Sum(nil)), info.Mode(), nil
}

func (s *sparseScanState) visitEntry(item sparseDirEntry, entry fs.DirEntry) (*sparseDirEntry, error) {
	name := entry.Name()
	if name == ".git" || name == ".DS_Store" {
		return nil, nil
	}
	rel := name
	if item.rel != "" {
		rel = filepath.Join(item.rel, name)
	}
	if !sourcePathAllowed(rel) {
		return nil, nil
	}
	info, err := s.root.Lstat(rel)
	if err != nil || info.Mode()&fs.ModeSymlink != 0 {
		return nil, nil
	}
	abs := filepath.Join(s.dir, rel)
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil || resolved != abs {
		return nil, nil
	}
	if info.IsDir() {
		return s.visitDir(rel, name, item.depth), nil
	}
	if !info.Mode().IsRegular() || info.Size() > maxSparseSingleFileBytes {
		return nil, nil
	}
	return nil, s.recordFile(rel, info.Size())
}

func (s *sparseScanState) visitDir(rel, name string, depth int) *sparseDirEntry {
	if depth >= maxSparseWalkDepth || isSkippedSparseDirName(name) {
		return nil
	}
	if _, err := s.root.Lstat(filepath.Join(rel, ".git")); err == nil {
		return nil
	}
	return &sparseDirEntry{rel: rel, depth: depth + 1}
}

func (s *sparseScanState) recordFile(rel string, size int64) error {
	if len(s.tracked)+1 > maxSparseFileCount || s.totalBytes+size > maxSparseTotalBytes {
		return errors.New(sparseBaselineBudgetErr)
	}
	digest, _, err := regularFileSHA256AndMode(s.root, s.dir, rel)
	if err != nil {
		return err
	}
	s.digests[rel] = digest
	s.tracked = append(s.tracked, rel)
	s.totalBytes += size
	return nil
}

func inspectSparseDirectoryBaseline(ctx context.Context, dir string) (WorkspaceBaseline, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return WorkspaceBaseline{}, err
	}
	defer func() { _ = root.Close() }()
	state := &sparseScanState{
		root:    root,
		dir:     dir,
		digests: make(map[string]string),
	}
	queue := []sparseDirEntry{{rel: "", depth: 0}}
	for len(queue) > 0 {
		if err := ctx.Err(); err != nil {
			return WorkspaceBaseline{}, err
		}
		item := queue[0]
		queue = queue[1:]
		nextDirs, err := state.scanDirectory(item)
		if err != nil {
			return WorkspaceBaseline{}, err
		}
		queue = append(queue, nextDirs...)
	}
	slices.Sort(state.tracked)
	return WorkspaceBaseline{
		Status:      GitStatusResult{IsGitRepo: false, Branch: sparseBranchLabel(dir)},
		Revision:    computeSparseRevision(dir, state.digests),
		Sparse:      true,
		FileDigests: state.digests,
		tracked:     state.tracked,
	}, nil
}

func (s *sparseScanState) scanDirectory(item sparseDirEntry) ([]sparseDirEntry, error) {
	fullDir := s.dir
	if item.rel != "" {
		fullDir = filepath.Join(s.dir, item.rel)
	}
	entries, err := os.ReadDir(fullDir)
	if err != nil {
		return nil, err
	}
	var subdirs []sparseDirEntry
	for _, entry := range entries {
		next, err := s.visitEntry(item, entry)
		if err != nil {
			return nil, err
		}
		if next != nil {
			subdirs = append(subdirs, *next)
		}
	}
	return subdirs, nil
}

func copySparseBaselineFiles(ctx context.Context, dir string, target *os.Root, paths []string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	for _, name := range paths {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := readSource(root, name, nil, target); err != nil {
			return err
		}
	}
	return nil
}

func (b WorkspaceBaseline) materializeAndCommitSparse(
	ctx context.Context,
	dir, dest string,
	target *os.Root,
	mode, branch string,
	selected []string,
) (string, error) {
	if mode != "head" && mode != "current" {
		return "", errors.New("choose a workspace baseline before editing")
	}
	if len(selected) > 0 {
		return "", errors.New("sparse baseline includes eligible files automatically")
	}
	if err := copySparseBaselineFiles(ctx, dir, target, b.tracked); err != nil {
		return "", err
	}
	next, err := InspectBaseline(ctx, dir)
	if err != nil {
		return "", err
	}
	if !next.Sparse || b.Revision != next.Revision {
		return "", errors.New("workspace changed during preparation; review the baseline again")
	}
	sha, err := commitPrivateBaseline(ctx, dest, branch)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(baselineRecord{
		Source:      b.Status,
		Revision:    b.Revision,
		IndexSHA256: hex.EncodeToString(b.indexDigest[:]),
		Mode:        mode,
		Branch:      branch,
		Commit:      sha,
		Sparse:      true,
		FileDigests: b.FileDigests,
	})
	if err != nil {
		return "", err
	}
	return sha, target.WriteFile(".git/solir-baseline.json", data, 0600)
}

func readBaselineRecord(worktreeDir string) (baselineRecord, error) {
	name := filepath.Join(worktreeDir, ".git", "solir-baseline.json")
	info, err := os.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return baselineRecord{}, errors.New("missing workspace baseline")
	}
	data, err := os.ReadFile(name)
	if err != nil {
		return baselineRecord{}, err
	}
	var record baselineRecord
	if err := json.Unmarshal(data, &record); err != nil {
		return baselineRecord{}, err
	}
	return record, nil
}

func ReadSparseBaseline(worktreeDir string) (SparseBaselineInfo, bool, error) {
	record, err := readBaselineRecord(worktreeDir)
	if err != nil {
		return SparseBaselineInfo{}, false, err
	}
	if !record.Sparse {
		return SparseBaselineInfo{}, false, nil
	}
	digests := make(map[string]string, len(record.FileDigests))
	maps.Copy(digests, record.FileDigests)
	return SparseBaselineInfo{
		Revision:    record.Revision,
		Branch:      record.Branch,
		Commit:      record.Commit,
		FileDigests: digests,
	}, true, nil
}

func DetectChildGitRepos(dir string, limit int) []string {
	entries, err := os.ReadDir(dir)
	if err != nil || limit <= 0 {
		return nil
	}
	var repos []string
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		info, err := os.Lstat(filepath.Join(dir, name))
		if err != nil || !info.IsDir() || info.Mode()&fs.ModeSymlink != 0 {
			continue
		}
		if _, gitErr := os.Lstat(filepath.Join(dir, name, ".git")); gitErr != nil {
			continue
		}
		repos = append(repos, name)
	}
	slices.Sort(repos)
	if len(repos) > limit {
		return repos[:limit]
	}
	return repos
}

func collectSparsePatchPaths(patches []ThreadPatch) ([]string, error) {
	if len(patches) == 0 {
		return nil, errors.New("no patches to apply")
	}
	seen := make(map[string]bool)
	var paths []string
	for _, patch := range patches {
		if len(patch.Paths) == 0 {
			return nil, errors.New("empty patch paths")
		}
		for _, p := range patch.Paths {
			if !reviewablePath(p) {
				return nil, fmt.Errorf("cannot apply protected path %q", p)
			}
			if seen[p] {
				return nil, fmt.Errorf("duplicate patch target %q", p)
			}
			seen[p] = true
			paths = append(paths, p)
		}
	}
	return paths, nil
}

func checkSparseTargetAncestors(root *os.Root, projectDir, rel string) error {
	parent := filepath.Dir(rel)
	if parent == "." {
		return nil
	}
	parts := strings.Split(parent, string(filepath.Separator))
	current := ""
	for _, seg := range parts {
		if current == "" {
			current = seg
		} else {
			current = filepath.Join(current, seg)
		}
		err := checkOneSparseAncestor(root, projectDir, rel, current)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func checkOneSparseAncestor(root *os.Root, projectDir, targetRel, anc string) error {
	info, err := root.Lstat(anc)
	if errors.Is(err, fs.ErrNotExist) {
		return fs.ErrNotExist
	}
	if err != nil || !info.IsDir() {
		return fmt.Errorf("invalid target directory for %q", targetRel)
	}
	abs := filepath.Join(projectDir, anc)
	resolved, evalErr := filepath.EvalSymlinks(abs)
	if evalErr != nil || resolved != abs {
		return fmt.Errorf("target directory traverses symbolic link: %q", targetRel)
	}
	if _, gitErr := root.Lstat(filepath.Join(anc, ".git")); gitErr == nil {
		return fmt.Errorf("cannot modify nested Git repository path %q", targetRel)
	}
	return nil
}

func verifySparseFileCAS(root *os.Root, projectDir, rel string, baseDigests map[string]string) (fs.FileMode, error) {
	want, existed := baseDigests[rel]
	if !existed {
		_, err := root.Lstat(rel)
		if errors.Is(err, fs.ErrNotExist) {
			return 0644, nil
		}
		return 0, fmt.Errorf("conflict on %q: file already exists in project directory", rel)
	}
	got, mode, err := regularFileSHA256AndMode(root, projectDir, rel)
	if err != nil || got != want {
		return 0, fmt.Errorf("conflict on %q: file changed in project directory since baseline", rel)
	}
	return mode.Perm(), nil
}

func applyPatchInDir(ctx context.Context, dir, diff string) error {
	cmd := gitCommand(ctx, dir, "apply", "--whitespace=nowarn", "-")
	cmd.Stdin = strings.NewReader(diff)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return wrapGitErr("apply sparse patch", string(out), err)
	}
	return nil
}

func stageSparseMutations(
	ctx context.Context,
	projRoot *os.Root,
	paths []string,
	baseDigests map[string]string,
	perms map[string]fs.FileMode,
	patches []ThreadPatch,
) ([]sparseFileMutation, error) {
	stageDir, err := os.MkdirTemp("", "solir-sparse-apply-")
	if err != nil {
		return nil, err
	}
	defer removeVerificationIndex(stageDir)
	stageRoot, err := os.OpenRoot(stageDir)
	if err != nil {
		return nil, err
	}
	for _, p := range paths {
		if _, existed := baseDigests[p]; !existed {
			continue
		}
		if err := readSource(projRoot, p, nil, stageRoot); err != nil {
			return nil, errors.Join(err, stageRoot.Close())
		}
	}
	if err := stageRoot.Close(); err != nil {
		return nil, err
	}
	if _, err := commitPrivateBaseline(ctx, stageDir, "sparse-verify"); err != nil {
		return nil, err
	}
	for _, patch := range patches {
		if err := applyPatchInDir(ctx, stageDir, patch.Diff); err != nil {
			return nil, err
		}
	}
	return collectStageMutations(stageDir, paths, perms)
}

func collectStageMutations(stageDir string, paths []string, perms map[string]fs.FileMode) ([]sparseFileMutation, error) {
	mutations := make([]sparseFileMutation, 0, len(paths))
	for _, p := range paths {
		target := filepath.Join(stageDir, p)
		info, err := os.Lstat(target)
		if errors.Is(err, fs.ErrNotExist) {
			mutations = append(mutations, sparseFileMutation{path: p, delete: true})
			continue
		}
		if err != nil || !info.Mode().IsRegular() {
			return nil, fmt.Errorf("patch produced unsupported entry for %q", p)
		}
		data, err := os.ReadFile(target)
		if err != nil {
			return nil, err
		}
		perm := perms[p]
		if perm == 0 {
			perm = 0644
		}
		if info.Mode()&0o111 != 0 {
			perm |= 0o111
		}
		mutations = append(mutations, sparseFileMutation{path: p, data: data, perm: perm})
	}
	return mutations, nil
}

func applyOneSparseMutation(root *os.Root, projectDir string, idx int, m sparseFileMutation) error {
	if m.delete {
		return root.Remove(m.path)
	}
	dir := filepath.Dir(m.path)
	if dir != "." {
		if err := root.MkdirAll(dir, 0755); err != nil {
			return err
		}
		if err := checkSparseTargetAncestors(root, projectDir, m.path); err != nil {
			return err
		}
	}
	tmpName := filepath.Clean(filepath.Join(dir, fmt.Sprintf(".solir-cas-%d-%d.tmp", os.Getpid(), idx)))
	f, err := root.OpenFile(tmpName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, m.perm)
	if err != nil {
		return err
	}
	if _, err := f.Write(m.data); err != nil {
		return errors.Join(err, f.Close(), root.Remove(tmpName))
	}
	if err := f.Sync(); err != nil {
		return errors.Join(err, f.Close(), root.Remove(tmpName))
	}
	if err := f.Close(); err != nil {
		return errors.Join(err, root.Remove(tmpName))
	}
	if err := root.Rename(tmpName, m.path); err != nil {
		return errors.Join(err, root.Remove(tmpName))
	}
	return nil
}

func preflightSparseCAS(root *os.Root, projectDir string, paths []string, baseDigests map[string]string) (map[string]fs.FileMode, error) {
	perms := make(map[string]fs.FileMode, len(paths))
	for _, p := range paths {
		if err := checkSparseTargetAncestors(root, projectDir, p); err != nil {
			return nil, err
		}
		perm, err := verifySparseFileCAS(root, projectDir, p, baseDigests)
		if err != nil {
			return nil, err
		}
		perms[p] = perm
	}
	return perms, nil
}

func ApplySparsePatchesCAS(ctx context.Context, projectDir string, baseDigests map[string]string, patches []ThreadPatch) error {
	rootDir, err := SourceRoot(ctx, projectDir)
	if err != nil || rootDir != projectDir {
		return errors.New("project root changed; reopen the project")
	}
	if _, gitErr := os.Lstat(filepath.Join(projectDir, ".git")); !errors.Is(gitErr, fs.ErrNotExist) {
		return errors.New("sparse apply requires a non-Git project directory")
	}
	paths, err := collectSparsePatchPaths(patches)
	if err != nil {
		return err
	}
	projRoot, err := os.OpenRoot(projectDir)
	if err != nil {
		return err
	}
	defer func() { _ = projRoot.Close() }()
	perms, err := preflightSparseCAS(projRoot, projectDir, paths, baseDigests)
	if err != nil {
		return err
	}
	mutations, err := stageSparseMutations(ctx, projRoot, paths, baseDigests, perms, patches)
	if err != nil {
		return err
	}
	if _, err := preflightSparseCAS(projRoot, projectDir, paths, baseDigests); err != nil {
		return err
	}
	for idx, m := range mutations {
		if err := applyOneSparseMutation(projRoot, projectDir, idx, m); err != nil {
			return err
		}
	}
	return nil
}

func refreshSparseDigests(projectDir string, digests map[string]string, appliedPaths []string) error {
	projRoot, err := os.OpenRoot(projectDir)
	if err != nil {
		return err
	}
	defer func() { _ = projRoot.Close() }()
	for _, p := range appliedPaths {
		digest, _, statErr := regularFileSHA256AndMode(projRoot, projectDir, p)
		if errors.Is(statErr, fs.ErrNotExist) {
			delete(digests, p)
			continue
		}
		if statErr != nil {
			return statErr
		}
		digests[p] = digest
	}
	return nil
}

func commitSparseAdvance(ctx context.Context, worktreeDir string) (string, error) {
	commands := [][]string{
		{"-c", "core.autocrlf=false", "add", "-A", "--", "."},
		{"-c", "user.name=Solir", "-c", "user.email=solir@local", "commit", "--no-gpg-sign", "--allow-empty", "--quiet", "-m", "chore: advance sparse workspace baseline"},
	}
	for _, args := range commands {
		if out, err := RunGit(ctx, worktreeDir, args...); err != nil {
			return "", wrapGitErr("advance sparse baseline", out, err)
		}
	}
	sha := ResolveGitHead(ctx, worktreeDir)
	if sha == "" {
		return "", errors.New("missing updated sparse baseline commit")
	}
	return sha, nil
}

func AdvanceSparseBaseline(ctx context.Context, worktreeDir, projectDir string, appliedPaths []string) (string, string, error) {
	record, err := readBaselineRecord(worktreeDir)
	if err != nil {
		return "", "", err
	}
	if !record.Sparse {
		return "", "", errors.New("not a sparse workspace baseline")
	}
	if record.FileDigests == nil {
		record.FileDigests = make(map[string]string)
	}
	if err := refreshSparseDigests(projectDir, record.FileDigests, appliedPaths); err != nil {
		return "", "", err
	}
	record.Revision = computeSparseRevision(projectDir, record.FileDigests)
	sha, err := commitSparseAdvance(ctx, worktreeDir)
	if err != nil {
		return "", "", err
	}
	record.Commit = sha
	data, err := json.Marshal(record)
	if err != nil {
		return "", "", err
	}
	if err := os.WriteFile(filepath.Join(worktreeDir, ".git", "solir-baseline.json"), data, 0600); err != nil {
		return "", "", err
	}
	return record.Revision, sha, nil
}
