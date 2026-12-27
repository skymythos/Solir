package goguard

import (
	"fmt"
	"go/ast"
	"slices"
	"strings"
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
		{name: "ValidateCron", methodNames: []string{"ValidateCron"}},
		{name: "IssueGrant", methodNames: []string{"IssueGrant"}},
		{name: "RunWorker", methodNames: []string{"RunWorker"}},
		{name: "RegisterGate", methodNames: []string{"RegisterGate"}},
		{name: "SearchSessions", methodNames: []string{"SearchSessions", "SearchSessionsWithSnippets"}},
		{name: "ArchiveColdSessions", methodNames: []string{"ArchiveColdSessions"}},
	}
)

func missingEngineWirings(seen map[string]bool) []violation {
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
	return out
}

func scanFileForEngineWirings(rel string, f *ast.File, seen map[string]bool) {
	if !slices.ContainsFunc(wiringScanDirs, func(root string) bool { return strings.HasPrefix(rel, root+"/") }) {
		return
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
}

func matchesEngineWiringCall(call *ast.CallExpr, w requiredEngineWiring) bool {
	if w.receiverField != "" {
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok || !slices.Contains(w.methodNames, sel.Sel.Name) {
			return false
		}
		return receiverMatchesField(sel.X, w.receiverField)
	}
	if sel, ok := call.Fun.(*ast.SelectorExpr); ok {
		return slices.Contains(w.methodNames, sel.Sel.Name)
	}
	if id, ok := call.Fun.(*ast.Ident); ok {
		return slices.Contains(w.methodNames, id.Name)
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
