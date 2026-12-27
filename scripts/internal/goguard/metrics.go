package goguard

import (
	"fmt"
	"go/ast"
	"go/token"
)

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
			if b := calcIfDepth(ifs, cur+1); b > best {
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

func calcIfDepth(s *ast.IfStmt, d int) int {
	best := d
	if b := calcNestingDepth(s.Body, d); b > best {
		best = b
	}
	if s.Else == nil {
		return best
	}
	if ei, ok := s.Else.(*ast.IfStmt); ok {
		if b := calcIfDepth(ei, d); b > best {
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
		if longElseChain(ifs) {
			out = append(out, violation{rule: "branch-chain", pos: formatPos(fset, relSlash, ifs.Pos()), msg: fnName + " has more than two else-if branches"})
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

func longElseChain(start *ast.IfStmt) bool {
	for range 3 {
		next, ok := start.Else.(*ast.IfStmt)
		if !ok {
			return false
		}
		start = next
	}
	return true
}
