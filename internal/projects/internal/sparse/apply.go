package sparse

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

type PatchInput struct {
	Paths []string
	Diff  string
}

type ApplyCallbacks struct {
	ReviewablePath func(string) bool
	ReadSource     func(*os.Root, string, *os.Root) error
	CommitBaseline func(context.Context, string, string) (string, error)
	ApplyPatch     func(context.Context, string, string) error
	RemoveTemp     func(string)
}

type fileMutation struct {
	path   string
	data   []byte
	perm   fs.FileMode
	delete bool
}

func collectPatchPaths(patches []PatchInput, reviewable func(string) bool) ([]string, error) {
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
			if !reviewable(p) {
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

func checkTargetAncestors(root *os.Root, projectDir, rel string) error {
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
		err := checkOneAncestor(root, projectDir, rel, current)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func checkOneAncestor(root *os.Root, projectDir, targetRel, anc string) error {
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

func verifyFileCAS(root *os.Root, projectDir, rel string, baseDigests map[string]string) (fs.FileMode, error) {
	want, existed := baseDigests[rel]
	if !existed {
		_, err := root.Lstat(rel)
		if errors.Is(err, fs.ErrNotExist) {
			return 0644, nil
		}
		return 0, fmt.Errorf("conflict on %q: file already exists in project directory", rel)
	}
	got, mode, err := RegularFileSHA256AndMode(root, projectDir, rel)
	if err != nil || got != want {
		return 0, fmt.Errorf("conflict on %q: file changed in project directory since baseline", rel)
	}
	return mode.Perm(), nil
}

func stageMutations(
	ctx context.Context,
	projRoot *os.Root,
	paths []string,
	baseDigests map[string]string,
	perms map[string]fs.FileMode,
	patches []PatchInput,
	cb ApplyCallbacks,
) ([]fileMutation, error) {
	stageDir, err := os.MkdirTemp("", "solir-sparse-apply-")
	if err != nil {
		return nil, err
	}
	defer cb.RemoveTemp(stageDir)
	stageRoot, err := os.OpenRoot(stageDir)
	if err != nil {
		return nil, err
	}
	for _, p := range paths {
		if _, existed := baseDigests[p]; !existed {
			continue
		}
		if err := cb.ReadSource(projRoot, p, stageRoot); err != nil {
			return nil, errors.Join(err, stageRoot.Close())
		}
	}
	if err := stageRoot.Close(); err != nil {
		return nil, err
	}
	if _, err := cb.CommitBaseline(ctx, stageDir, "sparse-verify"); err != nil {
		return nil, err
	}
	for _, patch := range patches {
		if err := cb.ApplyPatch(ctx, stageDir, patch.Diff); err != nil {
			return nil, err
		}
	}
	return collectStageMutations(stageDir, paths, perms)
}

func collectStageMutations(stageDir string, paths []string, perms map[string]fs.FileMode) ([]fileMutation, error) {
	mutations := make([]fileMutation, 0, len(paths))
	for _, p := range paths {
		target := filepath.Join(stageDir, p)
		info, err := os.Lstat(target)
		if errors.Is(err, fs.ErrNotExist) {
			mutations = append(mutations, fileMutation{path: p, delete: true})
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
		mutations = append(mutations, fileMutation{path: p, data: data, perm: perm})
	}
	return mutations, nil
}

func applyOneMutation(root *os.Root, projectDir string, idx int, m fileMutation) error {
	if m.delete {
		return root.Remove(m.path)
	}
	dir := filepath.Dir(m.path)
	if dir != "." {
		if err := root.MkdirAll(dir, 0755); err != nil {
			return err
		}
		if err := checkTargetAncestors(root, projectDir, m.path); err != nil {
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

func preflightCAS(root *os.Root, projectDir string, paths []string, baseDigests map[string]string) (map[string]fs.FileMode, error) {
	perms := make(map[string]fs.FileMode, len(paths))
	for _, p := range paths {
		if err := checkTargetAncestors(root, projectDir, p); err != nil {
			return nil, err
		}
		perm, err := verifyFileCAS(root, projectDir, p, baseDigests)
		if err != nil {
			return nil, err
		}
		perms[p] = perm
	}
	return perms, nil
}

func ApplyPatchesCAS(ctx context.Context, projectDir string, baseDigests map[string]string, patches []PatchInput, cb ApplyCallbacks) error {
	if _, gitErr := os.Lstat(filepath.Join(projectDir, ".git")); !errors.Is(gitErr, fs.ErrNotExist) {
		return errors.New("sparse apply requires a non-Git project directory")
	}
	paths, err := collectPatchPaths(patches, cb.ReviewablePath)
	if err != nil {
		return err
	}
	projRoot, err := os.OpenRoot(projectDir)
	if err != nil {
		return err
	}
	defer func() { _ = projRoot.Close() }()
	perms, err := preflightCAS(projRoot, projectDir, paths, baseDigests)
	if err != nil {
		return err
	}
	mutations, err := stageMutations(ctx, projRoot, paths, baseDigests, perms, patches, cb)
	if err != nil {
		return err
	}
	if _, err := preflightCAS(projRoot, projectDir, paths, baseDigests); err != nil {
		return err
	}
	for idx, m := range mutations {
		if err := applyOneMutation(projRoot, projectDir, idx, m); err != nil {
			return err
		}
	}
	return nil
}

func RefreshDigests(projectDir string, digests map[string]string, appliedPaths []string) error {
	projRoot, err := os.OpenRoot(projectDir)
	if err != nil {
		return err
	}
	defer func() { _ = projRoot.Close() }()
	for _, p := range appliedPaths {
		digest, _, statErr := RegularFileSHA256AndMode(projRoot, projectDir, p)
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
