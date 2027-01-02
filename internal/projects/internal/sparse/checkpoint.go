package sparse

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

func ShadowRepoPath(solirHome, workDir string) (string, error) {
	cleanHome := strings.TrimSpace(solirHome)
	if cleanHome == "" {
		return "", errors.New("solir home is required")
	}
	resolved, err := filepath.EvalSymlinks(workDir)
	if err != nil {
		resolved = filepath.Clean(workDir)
	}
	sum := sha256.Sum256([]byte(resolved))
	return filepath.Join(cleanHome, "checkpoints", hex.EncodeToString(sum[:])), nil
}

func QuoteFastImportPath(slash string) string {
	if !strings.ContainsAny(slash, "\"\\\n\r") {
		return slash
	}
	var b strings.Builder
	b.Grow(len(slash) + 4)
	b.WriteByte('"')
	for i := range len(slash) {
		switch slash[i] {
		case '\\':
			b.WriteString(`\\`)
		case '"':
			b.WriteString(`\"`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		default:
			b.WriteByte(slash[i])
		}
	}
	b.WriteByte('"')
	return b.String()
}

func readVerifiedCheckpointFile(root *os.Root, baseDir, rel string) ([]byte, fs.FileMode, error) {
	info, err := root.Lstat(rel)
	if err != nil {
		return nil, 0, err
	}
	if !info.Mode().IsRegular() {
		return nil, 0, fmt.Errorf("not a regular file: %q", rel)
	}
	if info.Size() > MaxSingleFileBytes {
		return nil, 0, fmt.Errorf("file exceeds sparse checkpoint size limit: %q", rel)
	}
	abs := filepath.Join(baseDir, rel)
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil || resolved != abs {
		return nil, 0, fmt.Errorf("file changed or traverses symbolic link: %q", rel)
	}
	file, err := root.Open(rel)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = file.Close() }()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(opened, info) {
		return nil, 0, fmt.Errorf("file changed while reading: %q", rel)
	}
	data, err := io.ReadAll(io.LimitReader(file, MaxSingleFileBytes+1))
	if err != nil {
		return nil, 0, err
	}
	if int64(len(data)) > MaxSingleFileBytes {
		return nil, 0, fmt.Errorf("file grew past sparse checkpoint size limit: %q", rel)
	}
	return data, info.Mode(), nil
}

func WriteFastImportStream(ctx context.Context, dst io.Writer, resolvedWorkDir, refName, message string, paths []string) error {
	w := bufio.NewWriter(dst)
	header := fmt.Sprintf("feature done\ncommit %s\nauthor Solir <solir@local> 0 +0000\ncommitter Solir <solir@local> 0 +0000\ndata %d\n%s\ndeleteall\n", refName, len(message), message)
	if _, err := w.WriteString(header); err != nil {
		return err
	}
	root, err := os.OpenRoot(resolvedWorkDir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	for _, rel := range paths {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := writeOneEntry(w, root, resolvedWorkDir, rel); err != nil {
			return err
		}
	}
	if _, err := w.WriteString("\ndone\n"); err != nil {
		return err
	}
	return w.Flush()
}

func writeOneEntry(w *bufio.Writer, root *os.Root, resolvedWorkDir, rel string) error {
	data, modeBits, err := readVerifiedCheckpointFile(root, resolvedWorkDir, rel)
	if err != nil {
		return err
	}
	mode := "100644"
	if modeBits&0111 != 0 {
		mode = "100755"
	}
	quoted := QuoteFastImportPath(filepath.ToSlash(rel))
	if _, err := fmt.Fprintf(w, "M %s inline %s\ndata %d\n", mode, quoted, len(data)); err != nil {
		return err
	}
	if _, err := w.Write(data); err != nil {
		return err
	}
	return w.WriteByte('\n')
}
