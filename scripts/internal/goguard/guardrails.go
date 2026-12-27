package goguard

import (
	"fmt"
	"go/ast"
	"go/token"
	"strings"
)

func findImportIdent(f *ast.File, targetPath string) string {
	for _, imp := range f.Imports {
		if strings.Trim(imp.Path.Value, "`\"") != targetPath {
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

func checkNoHardcodedCJK(relSlash, content string) []violation {
	var out []violation
	for idx, line := range strings.Split(content, "\n") {
		if !containsCJK(line) {
			continue
		}
		lineNum := idx + 1
		out = append(out, violation{
			rule: "no-hardcoded-cjk",
			pos:  fmt.Sprintf("%s:%d", relSlash, lineNum),
			msg:  "hardcoded CJK rune is banned in Go files; use English identifiers and packages/i18n keys",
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
	clock := findImportIdent(f, "time")
	bubble := findImportIdent(f, "testing/synctest")
	dotClock := false
	for _, imp := range f.Imports {
		if imp.Name != nil && imp.Name.Name == "." && strings.Trim(imp.Path.Value, "`\"") == "time" {
			dotClock = true
		}
	}
	ast.PreorderStack(f, nil, func(n ast.Node, stack []ast.Node) bool {
		if _, literal := n.(*ast.FuncLit); literal && len(stack) > 0 {
			call, ok := stack[len(stack)-1].(*ast.CallExpr)
			if ok && len(call.Args) == 2 && call.Args[1] == n && isSelectorCall(call, bubble, "Test") {
				return false
			}
		}
		sleep := false
		switch x := n.(type) {
		case *ast.SelectorExpr:
			id, qual := x.X.(*ast.Ident)
			sleep = qual && id.Name == clock && id.Obj == nil && x.Sel.Name == "Sleep"
		case *ast.Ident:
			sleep = dotClock && x.Name == "Sleep" && x.Obj == nil
			if len(stack) > 0 {
				if parent, ok := stack[len(stack)-1].(*ast.SelectorExpr); ok && parent.Sel == x {
					return true
				}
			}
		}
		if sleep {
			out = append(out, violation{rule: "no-test-sleep", pos: formatPos(fset, relSlash, n.Pos()), msg: "Use testing/synctest or channel synchronization instead of wall-clock sleeps"})
		}
		return true
	})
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
