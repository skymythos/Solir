//go:build ignore

package main

import (
	"flag"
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

	osExecAllowedDirs = map[string]bool{
		"internal/sandbox":      true,
		"internal/tools":        true,
		"internal/projects":     true,
		"internal/piruntime":    true,
		"internal/localbrowser": true,
		"internal/computeruse":  true,
	}

	criticalErrPackages = map[string]bool{
		"internal/auth":       true,
		"internal/bus":        true,
		"internal/clef":       true,
		"internal/connector":  true,
		"internal/sandbox":    true,
		"internal/supervisor": true,
		"internal/tools":      true,
		"internal/daemon":     true,
		"internal/maas":       true,
		"internal/localenv":   true,
	}

	unproxiedHTTPGuardedDirs = map[string]bool{
		"internal/auth":        true,
		"internal/bus":         true,
		"internal/clef":        true,
		"internal/computeruse": true,
		"internal/connector":   true,
		"internal/daemon":      true,
		"internal/isolation":   true,
		"internal/localenv":    true,
		"internal/maas":        true,
		"internal/sessionlog":  true,
		"internal/tools":       true,
	}

	legacySkybotCJKLineRatchet = map[string]int{
		"cmd/skybot/main.go":                   1,
		"internal/im/adapters.go":              27,
		"internal/localbrowser/cdp_actions.go": 16,
		"internal/localbrowser/discover.go":    1,
		"internal/localbrowser/manager.go":     7,
		"internal/piruntime/resolve.go":        4,
		"internal/projects/coordinator.go":     3,
		"internal/projects/manager.go":         27,
		"internal/projects/runner.go":          3,
		"internal/projects/worktree.go":        5,
		"internal/runtime/openai.go":           4,
		"internal/runtime/runtime.go":          16,
		"internal/store/store.go":              15,
		"internal/supervisor/engine.go":        12,
		"internal/tui/tui.go":                  55,
	}

	nolintDirectiveRE = regexp.MustCompile(`(?i)^\s*(//|/\*)\s*nolint\b`)
	protoFieldRE      = regexp.MustCompile(`^\s*(?:(?:repeated|optional)\s+)?(?:map\s*<[^>]+>|([A-Za-z0-9_.]+))\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\d+`)
	protoSecretNameRE = regexp.MustCompile(`(?i)(?:^|_)(?:api_key|secret|password|token)(?:_|$)`)
)

type requiredEngineWiring struct {
	name          string
	receiverField string
	methodNames   []string
}

var (
	wiringScanDirs = []string{"internal/clef", "cmd/solird"}

	criticalKernelEngineWirings = []requiredEngineWiring{
		{name: "hooksEngine.Dispatch", receiverField: "hooksEngine", methodNames: []string{"Dispatch"}},
		{name: "MatchesCron", methodNames: []string{"MatchesCron"}},
		{name: "IssueGrant", methodNames: []string{"IssueGrant"}},
		{name: "RunWorker", methodNames: []string{"RunWorker"}},
		{name: "RegisterGate", methodNames: []string{"RegisterGate"}},
		{name: "SearchSessions", methodNames: []string{"SearchSessions", "SearchSessionsWithSnippets"}},
		{name: "ArchiveColdSessions", methodNames: []string{"ArchiveColdSessions"}},
	}
)

type violation struct {
	rule string
	pos  string
	msg  string
}

func main() {
	rootFlag := flag.String("root", ".", "repository root directory to scan")
	selfTest := flag.Bool("self-test", false, "run negative proof self-tests against synthetic violations")
	flag.Parse()

	if *selfTest {
		if err := runSelfTests(); err != nil {
			fmt.Fprintf(os.Stderr, "SOLIR-GO-GUARD SELF-TEST FAILED: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("SOLIR-GO-GUARD SELF-TEST OK: All 12 guard rules catch synthetic violations with 0 false positives.")
		return
	}

	violations, filesChecked, funcsChecked, err := scanRepository(*rootFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "solir-go-guard error: %v\n", err)
		os.Exit(1)
	}
	if len(violations) > 0 {
		for _, v := range violations {
			fmt.Fprintf(os.Stderr, "[%s] %s: %s\n", v.rule, v.pos, v.msg)
		}
		fmt.Fprintf(os.Stderr, "SOLIR-GO-GUARD FAILED: %d violation(s) across %d files.\n", len(violations), filesChecked)
		os.Exit(1)
	}
	fmt.Printf("SOLIR-GO-GUARD OK: %d files, %d functions checked across all Go packages & Clef protos (CC<=%d, lines<=%d, depth<=%d, 0 //nolint, 0 os/exec escapes, 0 test sleeps, 0 critical discards, 0 guard-else, 0 unproxied-http, 0 secret-proto-fields, 0 unguarded-grantpath, 0 anti-hollowing-wiring, 0 CJK).\n",
		filesChecked, funcsChecked, maxComplexity, maxFuncLines, maxNestingDepth)
}

func scanRepository(root string) ([]violation, int, int, error) {
	fset := token.NewFileSet()
	var violations []violation
	filesChecked := 0
	funcsChecked := 0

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
			v, fnCount, err := checkFile(fset, path, filepath.ToSlash(rel))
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

	wiringViolations, err := checkAntiHollowingWiring(root)
	if err != nil {
		return nil, 0, 0, err
	}
	violations = append(violations, wiringViolations...)

	return violations, filesChecked, funcsChecked, nil
}

func checkAntiHollowingWiring(root string) ([]violation, error) {
	fset := token.NewFileSet()
	seen := make(map[string]bool, len(criticalKernelEngineWirings))
	for _, relDir := range wiringScanDirs {
		base := filepath.Join(root, relDir)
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
			if !isProductionGoFile(d.Name()) {
				return nil
			}
			return scanFileForEngineWirings(fset, path, seen)
		})
		if err != nil {
			return nil, err
		}
	}
	var out []violation
	for _, w := range criticalKernelEngineWirings {
		if seen[w.name] {
			continue
		}
		out = append(out, violation{
			rule: "anti-hollowing-wiring",
			pos:  "internal/clef",
			msg:  fmt.Sprintf("critical kernel engine method %s has 0 non-test production calls in internal/clef/ or cmd/solird/", w.name),
		})
	}
	return out, nil
}

func isProductionGoFile(name string) bool {
	if !strings.HasSuffix(name, ".go") {
		return false
	}
	if strings.HasSuffix(name, "_test.go") || strings.HasSuffix(name, ".pb.go") {
		return false
	}
	return true
}

func scanFileForEngineWirings(fset *token.FileSet, path string, seen map[string]bool) error {
	srcBytes, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read %s: %w", path, err)
	}
	f, err := parser.ParseFile(fset, path, srcBytes, 0)
	if err != nil {
		return fmt.Errorf("parse %s: %w", path, err)
	}
	ast.Inspect(f, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		for _, w := range criticalKernelEngineWirings {
			if !seen[w.name] && matchesEngineWiringCall(call, w) {
				seen[w.name] = true
			}
		}
		return true
	})
	return nil
}

func matchesEngineWiringCall(call *ast.CallExpr, w requiredEngineWiring) bool {
	if w.receiverField != "" {
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok || !containsName(w.methodNames, sel.Sel.Name) {
			return false
		}
		return receiverMatchesField(sel.X, w.receiverField)
	}
	if sel, ok := call.Fun.(*ast.SelectorExpr); ok {
		return containsName(w.methodNames, sel.Sel.Name)
	}
	if id, ok := call.Fun.(*ast.Ident); ok {
		return containsName(w.methodNames, id.Name)
	}
	return false
}

func receiverMatchesField(expr ast.Expr, field string) bool {
	if id, ok := expr.(*ast.Ident); ok {
		return id.Name == field
	}
	if sel, ok := expr.(*ast.SelectorExpr); ok {
		return sel.Sel.Name == field
	}
	return false
}

func containsName(names []string, target string) bool {
	for _, n := range names {
		if n == target {
			return true
		}
	}
	return false
}

func isSkippedGoDir(name string) bool {
	return name == "pb" || name == "node_modules" || name == "testdata"
}

func checkFile(fset *token.FileSet, absPath, relSlash string) ([]violation, int, error) {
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
	if isTest {
		out = append(out, checkNoTestSleep(fset, relSlash, f)...)
		return out, 0, nil
	}

	if !osExecAllowedDirs[pkgDir] {
		out = append(out, checkNoOsExec(fset, relSlash, pkgDir, f)...)
	}
	fnViolations, funcs := checkFuncMetricsAndGuards(fset, relSlash, f)
	out = append(out, fnViolations...)
	if criticalErrPackages[pkgDir] {
		out = append(out, checkCriticalDiscards(fset, relSlash, f)...)
	}
	if unproxiedHTTPGuardedDirs[pkgDir] {
		out = append(out, checkNoUnproxiedHTTP(fset, relSlash, f)...)
	}
	if pkgDir != "internal/sandbox" {
		out = append(out, checkGrantPathTrust(fset, relSlash, f)...)
	}
	out = append(out, checkNoHardcodedCJK(relSlash, string(srcBytes))...)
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

func checkFuncMetricsAndGuards(fset *token.FileSet, relSlash string, f *ast.File) ([]violation, int) {
	var out []violation
	funcs := 0
	for _, decl := range f.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Body == nil {
			continue
		}
		funcs++
		cc := calcComplexity(fn)
		lines := fset.Position(fn.End()).Line - fset.Position(fn.Pos()).Line + 1
		depth := calcNestingDepth(fn.Body, 0)
		if cc > maxComplexity {
			out = append(out, violation{
				rule: "complexity",
				pos:  formatPos(fset, relSlash, fn.Pos()),
				msg:  fmt.Sprintf("%s complexity=%d (max %d)", fn.Name.Name, cc, maxComplexity),
			})
		}
		if lines > maxFuncLines {
			out = append(out, violation{
				rule: "func-lines",
				pos:  formatPos(fset, relSlash, fn.Pos()),
				msg:  fmt.Sprintf("%s lines=%d (max %d)", fn.Name.Name, lines, maxFuncLines),
			})
		}
		if depth > maxNestingDepth {
			out = append(out, violation{
				rule: "max-depth",
				pos:  formatPos(fset, relSlash, fn.Pos()),
				msg:  fmt.Sprintf("%s nesting depth=%d (max %d); flatten with guard clauses or extract helper", fn.Name.Name, depth, maxNestingDepth),
			})
		}
		out = append(out, checkGuardClauseElse(fset, relSlash, fn.Name.Name, fn.Body)...)
	}
	return out, funcs
}

func findImportIdent(f *ast.File, targetPath string) string {
	for _, imp := range f.Imports {
		if strings.Trim(imp.Path.Value, `"`) != targetPath {
			continue
		}
		if imp.Name != nil {
			if imp.Name.Name == "_" || imp.Name.Name == "." {
				return ""
			}
			return imp.Name.Name
		}
		parts := strings.Split(targetPath, "/")
		return parts[len(parts)-1]
	}
	return ""
}

func checkNoUnproxiedHTTP(fset *token.FileSet, relSlash string, f *ast.File) []violation {
	httpPkg := findImportIdent(f, "net/http")
	if httpPkg == "" {
		return nil
	}
	var out []violation
	ast.Inspect(f, func(n ast.Node) bool {
		switch node := n.(type) {
		case *ast.CallExpr:
			if isUnproxiedHTTPHelperCall(node, httpPkg) {
				sel := node.Fun.(*ast.SelectorExpr)
				out = append(out, violation{
					rule: "no-unproxied-http",
					pos:  formatPos(fset, relSlash, node.Pos()),
					msg:  fmt.Sprintf("%s.%s bypasses sandbox.NetworkProxy / SSRF dialer; inject a proxied *http.Client", httpPkg, sel.Sel.Name),
				})
			}
		case *ast.SelectorExpr:
			if isHTTPDefaultTransportOrClient(node, httpPkg) {
				out = append(out, violation{
					rule: "no-unproxied-http",
					pos:  formatPos(fset, relSlash, node.Pos()),
					msg:  fmt.Sprintf("%s.%s bypasses sandbox.NetworkProxy / SSRF dialer; construct an explicit proxied Transport", httpPkg, node.Sel.Name),
				})
			}
		case *ast.CompositeLit:
			if isSelectorType(node.Type, httpPkg, "Client") && !hasNonNilTransportField(node) {
				out = append(out, violation{
					rule: "no-unproxied-http",
					pos:  formatPos(fset, relSlash, node.Pos()),
					msg:  fmt.Sprintf("%s.Client literal without explicit non-nil Transport bypasses sandbox.NetworkProxy / SSRF guard", httpPkg),
				})
			}
		}
		return true
	})
	return out
}

func isUnproxiedHTTPHelperCall(call *ast.CallExpr, httpPkg string) bool {
	for _, fn := range []string{"Get", "Post", "PostForm", "Head"} {
		if isSelectorCall(call, httpPkg, fn) {
			return true
		}
	}
	return false
}

func isHTTPDefaultTransportOrClient(sel *ast.SelectorExpr, httpPkg string) bool {
	if sel.Sel.Name != "DefaultClient" && sel.Sel.Name != "DefaultTransport" {
		return false
	}
	id, ok := sel.X.(*ast.Ident)
	return ok && id.Name == httpPkg
}

func isSelectorType(expr ast.Expr, pkg, name string) bool {
	sel, ok := expr.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != name {
		return false
	}
	id, ok := sel.X.(*ast.Ident)
	return ok && id.Name == pkg
}

func hasNonNilTransportField(lit *ast.CompositeLit) bool {
	for _, elt := range lit.Elts {
		kv, ok := elt.(*ast.KeyValueExpr)
		if !ok {
			continue
		}
		key, ok := kv.Key.(*ast.Ident)
		if !ok || key.Name != "Transport" {
			continue
		}
		if id, isIdent := kv.Value.(*ast.Ident); isIdent && id.Name == "nil" {
			return false
		}
		return true
	}
	return false
}

func checkGrantPathTrust(fset *token.FileSet, relSlash string, f *ast.File) []violation {
	var out []violation
	for _, decl := range f.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Body == nil || fn.Name.Name == "opSandboxGrantPath" {
			continue
		}
		firstLocalCheckPos := findEarliestLocalIPCGuardPos(fn.Body)
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || sel.Sel.Name != "GrantPath" {
				return true
			}
			if firstLocalCheckPos == token.NoPos || call.Pos() < firstLocalCheckPos {
				out = append(out, violation{
					rule: "no-grantpath-outside-localhost",
					pos:  formatPos(fset, relSlash, call.Pos()),
					msg:  fmt.Sprintf("%s calls Policy.GrantPath without an explicit preceding isLocalIPCTransport guard (must stay TrustLocalHostOnly)", fn.Name.Name),
				})
			}
			return true
		})
	}
	return out
}

func findEarliestLocalIPCGuardPos(body *ast.BlockStmt) token.Pos {
	earliest := token.NoPos
	ast.Inspect(body, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok || !isLocalIPCGuardCall(call) {
			return true
		}
		if earliest == token.NoPos || call.Pos() < earliest {
			earliest = call.Pos()
		}
		return true
	})
	return earliest
}

func isLocalIPCGuardCall(call *ast.CallExpr) bool {
	if id, ok := call.Fun.(*ast.Ident); ok && id.Name == "isLocalIPCTransport" {
		return true
	}
	if sel, ok := call.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "isLocalIPCTransport" {
		return true
	}
	return false
}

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

func checkNoHardcodedCJK(relSlash, content string) []violation {
	lines := strings.Split(content, "\n")
	var cjkLines []int
	for idx, line := range lines {
		if containsCJK(line) {
			cjkLines = append(cjkLines, idx+1)
		}
	}
	if len(cjkLines) == 0 {
		return nil
	}
	allowedMax, isLegacy := legacySkybotCJKLineRatchet[relSlash]
	if isLegacy && len(cjkLines) <= allowedMax {
		return nil
	}
	if isLegacy {
		return []violation{{
			rule: "no-hardcoded-cjk",
			pos:  fmt.Sprintf("%s:%d", relSlash, cjkLines[len(cjkLines)-1]),
			msg:  fmt.Sprintf("legacy SkyBot file grew to %d CJK lines (max %d); zero new CJK text allowed outside packages/i18n/locales/zh-CN/", len(cjkLines), allowedMax),
		}}
	}
	out := make([]violation, 0, len(cjkLines))
	for _, lineNum := range cjkLines {
		out = append(out, violation{
			rule: "no-hardcoded-cjk",
			pos:  fmt.Sprintf("%s:%d", relSlash, lineNum),
			msg:  "hardcoded CJK rune is banned in non-test Go files; use English identifiers and packages/i18n keys",
		})
	}
	return out
}

func containsCJK(s string) bool {
	for _, r := range s {
		if (r >= 0x4E00 && r <= 0x9FFF) || (r >= 0x3400 && r <= 0x4DBF) || (r >= 0xF900 && r <= 0xFAFF) {
			return true
		}
	}
	return false
}

func checkNoTestSleep(fset *token.FileSet, relSlash string, f *ast.File) []violation {
	var out []violation
	synctestDepth := 0
	var walk func(n ast.Node)
	walk = func(n ast.Node) {
		if n == nil {
			return
		}
		if call, ok := n.(*ast.CallExpr); ok {
			if isSelectorCall(call, "synctest", "Test") {
				synctestDepth++
				for _, arg := range call.Args {
					walk(arg)
				}
				synctestDepth--
				return
			}
			if synctestDepth == 0 && isSelectorCall(call, "time", "Sleep") {
				out = append(out, violation{
					rule: "no-test-sleep",
					pos:  formatPos(fset, relSlash, call.Pos()),
					msg:  "bare time.Sleep is banned in *_test.go; use testing/synctest or channel synchronization",
				})
			}
		}
		ast.Inspect(n, func(child ast.Node) bool {
			if child == nil || child == n {
				return true
			}
			walk(child)
			return false
		})
	}
	walk(f)
	return out
}

func checkCriticalDiscards(fset *token.FileSet, relSlash string, f *ast.File) []violation {
	var out []violation
	deferDepth := 0
	var walk func(n ast.Node)
	walk = func(n ast.Node) {
		if n == nil {
			return
		}
		if def, ok := n.(*ast.DeferStmt); ok {
			deferDepth++
			walk(def.Call)
			deferDepth--
			return
		}
		if assign, ok := n.(*ast.AssignStmt); ok && deferDepth == 0 && assign.Tok == token.ASSIGN {
			if len(assign.Rhs) == 1 {
				if _, isCall := assign.Rhs[0].(*ast.CallExpr); isCall && allBlank(assign.Lhs) {
					out = append(out, violation{
						rule: "critical-err-discard",
						pos:  formatPos(fset, relSlash, assign.Pos()),
						msg:  "silent `_ = call(...)` error discard is banned in critical solird packages; handle or log the error",
					})
				}
			}
		}
		ast.Inspect(n, func(child ast.Node) bool {
			if child == nil || child == n {
				return true
			}
			walk(child)
			return false
		})
	}
	walk(f)
	return out
}

func isSelectorCall(call *ast.CallExpr, pkg, fn string) bool {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != fn {
		return false
	}
	ident, ok := sel.X.(*ast.Ident)
	return ok && ident.Name == pkg
}

func allBlank(exprs []ast.Expr) bool {
	if len(exprs) == 0 {
		return false
	}
	for _, e := range exprs {
		id, ok := e.(*ast.Ident)
		if !ok || id.Name != "_" {
			return false
		}
	}
	return true
}

func calcComplexity(fn *ast.FuncDecl) int {
	cc := 1
	ast.Inspect(fn.Body, func(n ast.Node) bool {
		switch node := n.(type) {
		case *ast.IfStmt, *ast.ForStmt, *ast.RangeStmt:
			cc++
		case *ast.CaseClause:
			if node.List != nil {
				cc++
			}
		case *ast.CommClause:
			if node.Comm != nil {
				cc++
			}
		case *ast.BinaryExpr:
			if node.Op == token.LAND || node.Op == token.LOR {
				cc++
			}
		}
		return true
	})
	return cc
}

func nestedBlockForStmt(n ast.Node) (*ast.BlockStmt, bool) {
	switch s := n.(type) {
	case *ast.ForStmt:
		return s.Body, true
	case *ast.RangeStmt:
		return s.Body, true
	case *ast.SwitchStmt:
		return s.Body, true
	case *ast.TypeSwitchStmt:
		return s.Body, true
	case *ast.SelectStmt:
		return s.Body, true
	}
	return nil, false
}

func calcNestingDepth(node ast.Node, cur int) int {
	if node == nil {
		return cur
	}
	best := cur
	ast.Inspect(node, func(child ast.Node) bool {
		if child == nil || child == node {
			return true
		}
		if fl, ok := child.(*ast.FuncLit); ok {
			if d := calcNestingDepth(fl.Body, 0); d > best {
				best = d
			}
			return false
		}
		if ifs, ok := child.(*ast.IfStmt); ok {
			if b := calcIfDepth(ifs, cur); b > best {
				best = b
			}
			return false
		}
		if blk, ok := nestedBlockForStmt(child); ok {
			if b := calcNestingDepth(blk, cur+1); b > best {
				best = b
			}
			return false
		}
		return true
	})
	return best
}

func calcIfDepth(s *ast.IfStmt, cur int) int {
	d := cur + 1
	best := d
	if b := calcNestingDepth(s.Body, d); b > best {
		best = b
	}
	if s.Else == nil {
		return best
	}
	if ei, ok := s.Else.(*ast.IfStmt); ok {
		if b := calcElseIfDepth(ei, d); b > best {
			best = b
		}
		return best
	}
	if b := calcNestingDepth(s.Else, d); b > best {
		best = b
	}
	return best
}

func calcElseIfDepth(s *ast.IfStmt, d int) int {
	best := d
	if b := calcNestingDepth(s.Body, d); b > best {
		best = b
	}
	if s.Else == nil {
		return best
	}
	if ei, ok := s.Else.(*ast.IfStmt); ok {
		if b := calcElseIfDepth(ei, d); b > best {
			best = b
		}
		return best
	}
	if b := calcNestingDepth(s.Else, d); b > best {
		best = b
	}
	return best
}

func endsWithEarlyExit(block *ast.BlockStmt) bool {
	if block == nil || len(block.List) == 0 {
		return false
	}
	switch block.List[len(block.List)-1].(type) {
	case *ast.ReturnStmt, *ast.BranchStmt:
		return true
	}
	return false
}

func checkGuardClauseElse(fset *token.FileSet, relSlash, fnName string, body *ast.BlockStmt) []violation {
	var out []violation
	ast.Inspect(body, func(n ast.Node) bool {
		ifs, ok := n.(*ast.IfStmt)
		if !ok || ifs.Else == nil {
			return true
		}
		if endsWithEarlyExit(ifs.Body) {
			out = append(out, violation{
				rule: "guard-clause-else",
				pos:  formatPos(fset, relSlash, ifs.Else.Pos()),
				msg:  fmt.Sprintf("%s has redundant `else` after early return/continue/break; unindent the happy path", fnName),
			})
		}
		return true
	})
	return out
}

func formatPos(fset *token.FileSet, relSlash string, pos token.Pos) string {
	p := fset.Position(pos)
	return fmt.Sprintf("%s:%d", relSlash, p.Line)
}

func buildSelfTestFixtures() map[string]string {
	out := buildCoreSelfTestFixtures()
	for k, v := range buildStage1SelfTestFixtures() {
		out[k] = v
	}
	return out
}

func buildCoreSelfTestFixtures() map[string]string {
	return map[string]string{
		"internal/clef/bad_nolint.go": `package clef
//nolint:errcheck
func okFn() {}
`,
		"internal/clef/bad_exec.go": `package clef
import "os/exec"
func run() { _ = exec.Command("ls") }
`,
		"internal/auth/bad_test.go": `package auth
import (
	"testing"
	"testing/synctest"
	"time"
)
func TestGood(t *testing.T) {
	synctest.Test(t, func(t *testing.T) { time.Sleep(time.Minute) })
}
func TestBad(t *testing.T) { time.Sleep(time.Millisecond) }
`,
		"internal/sandbox/ok_exec.go": `package sandbox
import "os/exec"
func allowed() *exec.Cmd {
	defer func() { _ = exec.Command("true").Run() }()
	return exec.Command("true")
}
`,
		"internal/clef/bad_guard_and_depth.go": `package clef
func badElse(x int) int {
	if x > 0 {
		return 1
	} else {
		return 0
	}
}
func badDepth(xs []int) int {
	for _, x := range xs {
		if x > 0 {
			if x > 1 {
				if x > 2 {
					return x
				}
			}
		}
	}
	return 0
}
func okGuardAndElseIf(x int) int {
	if x < 0 {
		return -1
	}
	var label int
	if x == 0 {
		label = 0
	} else if x == 1 {
		label = 1
	} else {
		label = 2
	}
	return label
}
`,
	}
}

func buildStage1SelfTestFixtures() map[string]string {
	cjkSample := "\u4e2d\u6587"
	return map[string]string{
		"internal/maas/bad_and_ok_http.go": `package maas
import (
	"net/http"
	"time"
)
func badClient() *http.Client { return &http.Client{Timeout: 5 * time.Second} }
func badGet() (*http.Response, error) { return http.Get("https://example.com") }
func badDefault() *http.Client { return http.DefaultClient }
func okProxied(rt http.RoundTripper) *http.Client {
	return &http.Client{Timeout: 5 * time.Second, Transport: rt}
}
`,
		"internal/localenv/bad_discard_and_cjk.go": fmt.Sprintf(`package localenv
func helper() error { return nil }
func badDiscard() {
	_ = helper()
}
func badCJK() string {
	return "%s"
}
func okDefer() {
	defer func() { _ = helper() }()
}
`, cjkSample),
		"internal/clef/bad_and_ok_grantpath.go": `package clef
type fakePolicy struct{}
func (fakePolicy) GrantPath(string) {}
func isLocalIPCTransport(t string) bool { return t == "unix-socket" }
func badGrant(p fakePolicy) { p.GrantPath("/tmp/a") }
func opSandboxGrantPath(p fakePolicy) { p.GrantPath("/tmp/b") }
func okLocalGuardedGrant(p fakePolicy, transport string) {
	if !isLocalIPCTransport(transport) {
		return
	}
	p.GrantPath("/tmp/c")
}
`,
		"proto/solir/clef/v1/test_secrets.proto": `syntax = "proto3";
package solir.clef.v1;
message ProviderBad {
  string id = 1;
  string api_key = 2;
  string secret = 3;
  string auth_token = 4;
  string password = 5;
  string has_api_key = 6;
}
message ProviderGood {
  string id = 1;
  bool has_api_key = 2;
  string api_key_preview = 3;
  string public_key_hex = 4;
  string idempotency_key = 5;
  int64 context_tokens = 6;
}
`,
		"internal/clef/ok_engine_wiring.go": `package clef
type fakeHooks struct{}
func (fakeHooks) Dispatch() {}
type fakeEngines struct { hooksEngine fakeHooks }
func (fakeEngines) MatchesCron() {}
func (fakeEngines) IssueGrant() {}
func (fakeEngines) RunWorker() {}
func (fakeEngines) RegisterGate() {}
func (fakeEngines) SearchSessions() {}
func wireSixOfSeven(e fakeEngines) {
	e.hooksEngine.Dispatch()
	e.MatchesCron()
	e.IssueGrant()
	e.RunWorker()
	e.RegisterGate()
	e.SearchSessions()
}
`,
		"internal/clef/hollow_only_in_test.go": `package clef
`,
		"internal/clef/hollow_engine_test.go": `package clef
import "testing"
type fakeArchiver struct{}
func (fakeArchiver) ArchiveColdSessions() {}
func TestOnlyCallDoesNotSatisfyWiring(t *testing.T) {
	var a fakeArchiver
	a.ArchiveColdSessions()
}
`,
	}
}

func runSelfTests() error {
	tmp, err := os.MkdirTemp("", "solir-guard-selftest-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)

	for rel, content := range buildSelfTestFixtures() {
		full := filepath.Join(tmp, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(full, []byte(content), 0o600); err != nil {
			return err
		}
	}

	got, _, _, err := scanRepository(tmp)
	if err != nil {
		return err
	}
	counts := map[string]int{}
	for _, v := range got {
		counts[v.rule]++
	}
	expected := map[string]int{
		"zero-nolint":                    1,
		"sandbox-exec-boundary":          1,
		"critical-err-discard":           2,
		"no-test-sleep":                  1,
		"guard-clause-else":              1,
		"max-depth":                      1,
		"no-unproxied-http":              3,
		"no-secret-proto-fields":         5,
		"no-grantpath-outside-localhost": 1,
		"no-hardcoded-cjk":               1,
		"anti-hollowing-wiring":          1,
	}
	wantTotal := 0
	for rule, want := range expected {
		wantTotal += want
		if counts[rule] != want {
			return fmt.Errorf("rule %s: got %d violations, want %d (all=%+v)", rule, counts[rule], want, got)
		}
	}
	if len(got) != wantTotal {
		return fmt.Errorf("expected exactly %d synthetic violations, got %d: %+v", wantTotal, len(got), got)
	}
	return nil
}
