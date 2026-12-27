package connector

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const maxSkillBundleSize = 8 << 20

func scanGlobalSkills(home string, bundle *MaterialScanBundle, seen map[string]bool) {
	scanSkillDirRoot(filepath.Join(home, ".claude", "skills"), "claude", "global", "", "", bundle, seen)
	scanSkillDirRoot(filepath.Join(home, ".codex", "skills"), "codex", "global", "", "", bundle, seen)
}

func scanSkillDirRoot(
	root string,
	source string,
	scope string,
	projName string,
	projPath string,
	bundle *MaterialScanBundle,
	seen map[string]bool,
) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		skillDir := filepath.Join(root, entry.Name())
		skillMD, err := readBoundedFile(filepath.Join(skillDir, "SKILL.md"), maxMaterialFileBytes)
		if err != nil {
			continue
		}
		archiveB64, files, zipBytes, err := archiveSkillDirBase64(skillDir)
		if err != nil {
			continue
		}
		addCandidate(bundle, seen, MaterialCandidate{
			Wire: ImportItemWire{
				ID:            deriveMaterialID("skill", source, scope, projPath, entry.Name()),
				Source:        source,
				Name:          clampName(entry.Name()),
				Scope:         scope,
				ProjectName:   projName,
				ProjectPath:   projPath,
				Kind:          "skill",
				ArchiveBase64: archiveB64,
				Files:         files,
			},
			Preview:           previewSnippet(string(skillMD)),
			SizeBytes:         int64(zipBytes),
			SelectedByDefault: true,
		})
	}
}

func archiveSkillDirBase64(skillDir string) (string, []string, int, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	var files []string
	totalBytes := 0
	err := filepath.WalkDir(skillDir, func(path string, d fs.DirEntry, walkErr error) error {
		return writeSkillZipEntry(skillDir, path, d, walkErr, zw, &files, &totalBytes)
	})
	if closeErr := zw.Close(); err == nil {
		err = closeErr
	}
	if err != nil || len(files) == 0 {
		return "", nil, 0, err
	}
	slices.Sort(files)
	return base64.StdEncoding.EncodeToString(buf.Bytes()), files, buf.Len(), nil
}

func writeSkillZipEntry(
	skillDir, path string,
	d fs.DirEntry,
	walkErr error,
	zw *zip.Writer,
	files *[]string,
	totalBytes *int,
) error {
	if walkErr != nil {
		return walkErr
	}
	if d.IsDir() {
		if strings.HasPrefix(d.Name(), ".") && path != skillDir {
			return filepath.SkipDir
		}
		return nil
	}
	if len(*files) >= maxSkillArchiveFiles {
		return nil
	}
	rel, err := filepath.Rel(skillDir, path)
	if err != nil {
		return err
	}
	raw, err := readBoundedFile(path, maxMaterialFileBytes)
	if err != nil {
		return nil
	}
	*totalBytes += len(raw)
	if *totalBytes > maxSkillBundleSize {
		return nil
	}
	relSlash := filepath.ToSlash(rel)
	w, err := zw.Create(relSlash)
	if err != nil {
		return err
	}
	if _, err := w.Write(raw); err != nil {
		return err
	}
	*files = append(*files, relSlash)
	return nil
}
