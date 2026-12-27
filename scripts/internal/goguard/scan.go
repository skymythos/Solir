package goguard

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const (
	maxComplexity   = 12
	maxFuncLines    = 95
	maxNestingDepth = 3
)

var (
	scanRoots = []string{"cmd", "internal", "packages"}

	nolintDirectiveRE = regexp.MustCompile(`(?i)^\s*(//|/\*)\s*nolint\b`)
	protoFieldRE      = regexp.MustCompile(`^\s*(?:(?:repeated|optional)\s+)?(?:map\s*<[^>]+>|([A-Za-z0-9_.]+))\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\d+`)
	protoSecretNameRE = regexp.MustCompile(`(?i)(?:^|_)(?:api_key|secret|password|token)(?:_|$)`)
)

type Policy struct {
	OSExecAllowedDirs        map[string]bool
	CriticalErrPackages      map[string]bool
	UnproxiedHTTPGuardedDirs map[string]bool
}

type violation struct {
	rule string
	pos  string
	msg  string
}

func (policy Policy) scanRepository(root string) ([]violation, int, int, error) {
	fset := token.NewFileSet()
	var violations []violation
	filesChecked := 0
	funcsChecked := 0
	wiring := make(map[string]bool, len(criticalKernelEngineWirings))

	for _, sub := range scanRoots {
		base := filepath.Join(root, sub)
		if _, err := os.Stat(base); os.IsNotExist(err) {
			continue
		}
		err := filepath.WalkDir(base, func(path string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if d.IsDir() {
				if isSkippedGoDir(d.Name()) {
					return filepath.SkipDir
				}
				return nil
			}
			if !strings.HasSuffix(d.Name(), ".go") || strings.HasSuffix(d.Name(), ".pb.go") {
				return nil
			}
			rel, err := filepath.Rel(root, path)
			if err != nil {
				return err
			}
			v, fnCount, err := policy.checkFile(fset, path, filepath.ToSlash(rel), wiring)
			if err != nil {
				return err
			}
			filesChecked++
			funcsChecked += fnCount
			violations = append(violations, v...)
			return nil
		})
		if err != nil {
			return nil, 0, 0, err
		}
	}

	protoViolations, protoFiles, err := checkProtoSecretFields(root)
	if err != nil {
		return nil, 0, 0, err
	}
	filesChecked += protoFiles
	violations = append(violations, protoViolations...)

	violations = append(violations, missingEngineWirings(wiring)...)
	return violations, filesChecked, funcsChecked, nil
}

func isSkippedGoDir(name string) bool {
	return name == "pb" || name == "node_modules" || name == "testdata"
}

func (policy Policy) checkFile(fset *token.FileSet, absPath, relSlash string, wiring map[string]bool) ([]violation, int, error) {
	srcBytes, err := os.ReadFile(absPath)
	if err != nil {
		return nil, 0, fmt.Errorf("read %s: %w", relSlash, err)
	}
	f, err := parser.ParseFile(fset, absPath, srcBytes, parser.ParseComments)
	if err != nil {
		return nil, 0, fmt.Errorf("parse %s: %w", relSlash, err)
	}
	isTest := strings.HasSuffix(relSlash, "_test.go")
	pkgDir := filepath.ToSlash(filepath.Dir(relSlash))
	out := checkNoNolint(fset, relSlash, f)
	out = append(out, checkNoHardcodedCJK(relSlash, string(srcBytes))...)
	if isTest {
		out = append(out, checkNoTestSleep(fset, relSlash, f)...)
		return out, 0, nil
	}

	out = append(out, checkSourcePolicy(fset, relSlash, f)...)
	scanFileForEngineWirings(relSlash, f, wiring)
	if !policy.OSExecAllowedDirs[pkgDir] {
		out = append(out, checkNoOsExec(fset, relSlash, pkgDir, f)...)
	}
	fnViolations, funcs := checkFuncMetricsAndGuards(fset, relSlash, f)
	out = append(out, fnViolations...)
	if inGuardedPackage(pkgDir, policy.CriticalErrPackages) {
		out = append(out, checkCriticalDiscards(fset, relSlash, f)...)
	}
	if inGuardedPackage(pkgDir, policy.UnproxiedHTTPGuardedDirs) {
		out = append(out, checkNoUnproxiedHTTP(fset, relSlash, f)...)
	}
	if pkgDir != "internal/sandbox" {
		out = append(out, checkGrantPathTrust(fset, relSlash, f)...)
	}
	return out, funcs, nil
}

func checkNoNolint(fset *token.FileSet, relSlash string, f *ast.File) []violation {
	var out []violation
	for _, cg := range f.Comments {
		for _, c := range cg.List {
			if nolintDirectiveRE.MatchString(c.Text) {
				out = append(out, violation{
					rule: "zero-nolint",
					pos:  formatPos(fset, relSlash, c.Pos()),
					msg:  "inline //nolint directive is banned; fix the root cause or tune global .golangci.yml",
				})
			}
		}
	}
	return out
}

func checkNoOsExec(fset *token.FileSet, relSlash, pkgDir string, f *ast.File) []violation {
	var out []violation
	for _, imp := range f.Imports {
		if strings.Trim(imp.Path.Value, `"`) == "os/exec" {
			out = append(out, violation{
				rule: "sandbox-exec-boundary",
				pos:  formatPos(fset, relSlash, imp.Pos()),
				msg:  fmt.Sprintf("os/exec is banned in %s; route subprocess execution through internal/sandbox or internal/tools", pkgDir),
			})
		}
	}
	return out
}

func formatPos(fset *token.FileSet, relSlash string, pos token.Pos) string {
	p := fset.Position(pos)
	return fmt.Sprintf("%s:%d", relSlash, p.Line)
}

func inGuardedPackage(dir string, guarded map[string]bool) bool {
	for prefix, enabled := range guarded {
		if enabled && (dir == prefix || strings.HasPrefix(dir, prefix+"/")) {
			return true
		}
	}
	return false
}
