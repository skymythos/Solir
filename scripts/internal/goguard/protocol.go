package goguard

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

func checkProtoSecretFields(root string) ([]violation, int, error) {
	protoDir := filepath.Join(root, "proto", "solir", "clef", "v1")
	if _, err := os.Stat(protoDir); os.IsNotExist(err) {
		return nil, 0, nil
	}
	var out []violation
	filesChecked := 0
	err := filepath.WalkDir(protoDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() || !strings.HasSuffix(d.Name(), ".proto") {
			return nil
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		filesChecked++
		out = append(out, scanProtoFileSecrets(filepath.ToSlash(rel), string(raw))...)
		return nil
	})
	return out, filesChecked, err
}

func scanProtoFileSecrets(relSlash, content string) []violation {
	var out []violation
	lines := strings.Split(content, "\n")
	inBlockComment := false
	for idx, rawLine := range lines {
		line, nextBlock := stripProtoComments(rawLine, inBlockComment)
		inBlockComment = nextBlock
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "reserved ") || strings.HasPrefix(trimmed, "option ") {
			continue
		}
		m := protoFieldRE.FindStringSubmatch(trimmed)
		if m == nil {
			continue
		}
		fieldType := m[1]
		fieldName := m[2]
		if !isForbiddenSecretProtoField(fieldType, fieldName) {
			continue
		}
		out = append(out, violation{
			rule: "no-secret-proto-fields",
			pos:  fmt.Sprintf("%s:%d", relSlash, idx+1),
			msg:  fmt.Sprintf("proto field %q (%s) carries secret/credential data over Clef RPC; route secrets via OS Keychain + stdin secrets.sync and expose only bool has_* or masked *_preview", fieldName, fieldType),
		})
	}
	return out
}

func stripProtoComments(line string, inBlock bool) (string, bool) {
	var b strings.Builder
	for i := 0; i < len(line); {
		if inBlock {
			end := strings.Index(line[i:], "*/")
			if end < 0 {
				return b.String(), true
			}
			i += end + 2
			inBlock = false
			continue
		}
		if i+1 < len(line) && line[i] == '/' && line[i+1] == '/' {
			break
		}
		if i+1 < len(line) && line[i] == '/' && line[i+1] == '*' {
			inBlock = true
			i += 2
			continue
		}
		b.WriteByte(line[i])
		i++
	}
	return b.String(), inBlock
}

func isForbiddenSecretProtoField(fieldType, fieldName string) bool {
	lower := strings.ToLower(fieldName)
	if !protoSecretNameRE.MatchString(lower) {
		return false
	}
	if fieldType == "bool" && strings.HasPrefix(lower, "has_") {
		return false
	}
	if strings.HasSuffix(lower, "_preview") {
		return false
	}
	return true
}
