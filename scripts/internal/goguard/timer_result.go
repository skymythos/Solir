package goguard

import (
	"go/ast"
	"go/token"
	"slices"
	"strings"
)

func initializer(expr ast.Expr) ast.Expr {
	id, ok := ast.Unparen(expr).(*ast.Ident)
	if !ok || id.Obj == nil {
		return expr
	}
	switch decl := id.Obj.Decl.(type) {
	case *ast.AssignStmt:
		if len(decl.Rhs) == 1 {
			return decl.Rhs[0]
		}
	case *ast.ValueSpec:
		if len(decl.Values) == 1 {
			return decl.Values[0]
		}
	}
	return expr
}

func (p *sourcePolicy) clockSource(expr ast.Expr) bool {
	expr = initializer(expr)
	if field, ok := expr.(*ast.SelectorExpr); ok && field.Sel.Name == "C" {
		if timerReset.MatchString(nameOf(field.X)) {
			return true
		}
		expr = initializer(field.X)
	}
	call, ok := expr.(*ast.CallExpr)
	if !ok {
		return false
	}
	sel, ok := call.Fun.(*ast.SelectorExpr)
	return ok && slices.Contains([]string{"time.After", "time.NewTimer", "time.NewTicker", "time.Tick"}, p.selector(sel))
}

func (p *sourcePolicy) boundedContext(expr ast.Expr) bool {
	call, ok := initializer(expr).(*ast.CallExpr)
	if !ok {
		return false
	}
	switch nameOf(call.Fun) {
	case "bind", "commandContext", "approvalContext", "viewerContext", "hookContext", "precheckContext":
		return true
	}
	sel, ok := call.Fun.(*ast.SelectorExpr)
	return ok && slices.Contains([]string{"context.WithTimeout", "context.WithTimeoutCause", "context.WithDeadline", "context.WithDeadlineCause"}, p.selector(sel))
}

func (p *sourcePolicy) matches(expr ast.Expr, target string) bool {
	sel, ok := ast.Unparen(expr).(*ast.SelectorExpr)
	return ok && p.selector(sel) == target
}

func (p *sourcePolicy) elapsed(expr ast.Expr) bool {
	switch x := ast.Unparen(expr).(type) {
	case *ast.CallExpr:
		if p.matches(x.Fun, "errors.Is") && len(x.Args) == 2 {
			return p.matches(x.Args[1], "context.DeadlineExceeded")
		}
		sel, ok := x.Fun.(*ast.SelectorExpr)
		if !ok || sel.Sel.Name != "After" {
			return false
		}
		now, ok := sel.X.(*ast.CallExpr)
		return ok && p.matches(now.Fun, "time.Now")
	case *ast.BinaryExpr:
		if x.Op == token.EQL {
			return p.matches(x.Y, "context.DeadlineExceeded") || p.matches(x.X, "context.DeadlineExceeded")
		}
		if x.Op == token.LSS || x.Op == token.LEQ {
			return p.elapsedComparison(x.Y, x.X)
		}
		if x.Op == token.GTR || x.Op == token.GEQ {
			return p.elapsedComparison(x.X, x.Y)
		}
	}
	return false
}

func (p *sourcePolicy) elapsedComparison(left, right ast.Expr) bool {
	if call, ok := left.(*ast.CallExpr); ok && p.matches(call.Fun, "time.Since") {
		return true
	}
	call, ok := right.(*ast.CallExpr)
	return ok && p.matches(call.Fun, "time.Until")
}

func (p *sourcePolicy) checkElapsedReturn(block *ast.BlockStmt) {
	for _, stmt := range block.List {
		if ret, ok := stmt.(*ast.ReturnStmt); ok && len(ret.Results) > 1 && !confirmed(ret.Results[0]) {
			continue
		}
		if confirmsTimer(stmt) {
			p.report("timer-success", stmt, "An elapsed deadline cannot confirm success")
		}
	}
}

func (p *sourcePolicy) isTimerReceive(stmt ast.Stmt) bool {
	var expr ast.Expr
	switch x := stmt.(type) {
	case *ast.ExprStmt:
		expr = x.X
	case *ast.AssignStmt:
		if len(x.Rhs) != 1 {
			return false
		}
		expr = x.Rhs[0]
	default:
		return false
	}
	receive, ok := ast.Unparen(expr).(*ast.UnaryExpr)
	if !ok || receive.Op != token.ARROW {
		return false
	}
	switch ch := ast.Unparen(receive.X).(type) {
	case *ast.CallExpr:
		sel, ok := ch.Fun.(*ast.SelectorExpr)
		return ok && (p.selector(sel) == "time.After" || (sel.Sel.Name == "Done" && p.boundedContext(sel.X)))
	case *ast.SelectorExpr:
		return ch.Sel.Name == "C" && (timerReset.MatchString(nameOf(ch.X)) || p.clockSource(ch.X))
	case *ast.Ident:
		return p.clockSource(ch)
	}
	return false
}

func confirmed(expr ast.Expr) bool {
	switch v := ast.Unparen(expr).(type) {
	case *ast.Ident:
		return v.Name == "true"
	case *ast.BasicLit:
		return slices.Contains([]string{"ok", "success", "ready", "confirmed", "connected", "completed", "accepted"}, strings.ToLower(nameOf(v)))
	case *ast.CompositeLit:
		for _, elt := range v.Elts {
			if kv, ok := elt.(*ast.KeyValueExpr); ok && slices.Contains([]string{"ok", "success", "ready", "status", "state"}, strings.ToLower(nameOf(kv.Key))) && confirmed(kv.Value) {
				return true
			}
		}
	}
	return false
}

func confirmsTimer(n ast.Node) bool {
	switch x := n.(type) {
	case *ast.ReturnStmt:
		if len(x.Results) == 0 {
			return false
		}
		last := x.Results[len(x.Results)-1]
		return confirmed(last) || nameOf(last) == "nil" && nameOf(x.Results[0]) != "false"
	case *ast.SendStmt:
		return confirmed(x.Value)
	case *ast.AssignStmt:
		for i, v := range x.Rhs {
			if i < len(x.Lhs) && slices.Contains([]string{"ok", "success", "ready", "status", "state", "connected"}, strings.ToLower(nameOf(x.Lhs[i]))) && confirmed(v) {
				return true
			}
		}
	}
	return false
}

func (p *sourcePolicy) checkTimerResult(body []ast.Stmt) {
	for _, stmt := range body {
		ast.Inspect(stmt, func(n ast.Node) bool {
			if _, ok := n.(*ast.FuncLit); ok {
				return false
			}
			if confirmsTimer(n) {
				p.report("timer-success", n, "A clock tick cannot confirm success")
				return false
			}
			return true
		})
	}
}
