package goguard

import (
	"fmt"
	"go/ast"
	"go/constant"
	"go/token"
	"regexp"
	"slices"
	"strings"
)

var limitField = regexp.MustCompile("(?i)(?:^max(?:[A-Z][A-Za-z0-9_]*)?|^min(?:imum[A-Za-z0-9_]*)?|(?:limit|capacity|timeout|deadline|interval|retries|retryCount|attempts|budget|threshold|pagesize|batchsize|ttl|backoff|delay|debounce|throttle|poll|bufferSize|concurrency|duration)(?:ms|seconds|millis|bytes)?)$")
var wireField = regexp.MustCompile("(?i)^(?:action|op|method|status|state|phase|event|eventtype|messagetype|protocol|sessionupdate)$")
var wireEnvelope = regexp.MustCompile("(?:Frame|Envelope|Event|Message|Notification|Request|Response)$")

func (p *sourcePolicy) checkLiterals(n ast.Node, stack []ast.Node) {
	switch x := n.(type) {
	case *ast.BinaryExpr:
		p.checkBinary(x)
	case *ast.CallExpr:
		p.checkArguments(x)
	case *ast.KeyValueExpr:
		name := nameOf(x.Key)
		if (strings.EqualFold(name, "type") || strings.EqualFold(name, "kind")) && insideEnvelope(stack) {
			name = "messageType"
		}
		p.checkValue(name, x.Value)
	case *ast.AssignStmt:
		if len(x.Lhs) == len(x.Rhs) {
			for i, lhs := range x.Lhs {
				p.checkValue(nameOf(lhs), x.Rhs[i])
			}
		}
	case *ast.ValueSpec:
		if len(x.Names) == len(x.Values) {
			for i, name := range x.Names {
				p.checkValue(name.Name, x.Values[i])
			}
		}
	case *ast.RangeStmt:
		p.checkNumber("loop bound", x.X)
	case *ast.SwitchStmt:
		name := wireName(x.Tag)
		if wireField.MatchString(name) {
			p.checkCases(x, name)
		}
	}
}

func (p *sourcePolicy) checkCases(stmt *ast.SwitchStmt, name string) {
	for _, item := range stmt.Body.List {
		for _, expr := range item.(*ast.CaseClause).List {
			p.checkWire(name, expr)
		}
	}
}

func insideEnvelope(stack []ast.Node) bool {
	for _, node := range slices.Backward(stack) {
		if lit, ok := node.(*ast.CompositeLit); ok {
			return wireEnvelope.MatchString(nameOf(lit.Type))
		}
	}
	return false
}

func wireName(expr ast.Expr) string {
	if call, ok := expr.(*ast.CallExpr); ok && len(call.Args) == 1 {
		switch nameOf(call.Fun) {
		case "TrimSpace", "ToLower", "ToUpper", "string":
			return wireName(call.Args[0])
		}
	}
	if sel, ok := expr.(*ast.SelectorExpr); ok && (sel.Sel.Name == "Type" || sel.Sel.Name == "Kind") {
		switch strings.ToLower(nameOf(sel.X)) {
		case "frame", "event", "envelope", "message", "payload", "msg", "response", "request":
			return "messageType"
		}
	}
	return nameOf(expr)
}

func (p *sourcePolicy) checkValue(name string, value ast.Expr) {
	if wireField.MatchString(name) {
		p.checkWire(name, value)
	}
	if limitField.MatchString(name) || timingField.MatchString(name) {
		p.checkNumber(name, value)
	}
}

func (p *sourcePolicy) checkWire(name string, value ast.Expr) {
	if lit, ok := ast.Unparen(value).(*ast.BasicLit); ok && lit.Kind == token.STRING && nameOf(lit) != "" {
		p.literal("wire-literal", name, lit)
	}
}

func (p *sourcePolicy) checkBinary(x *ast.BinaryExpr) {
	switch x.Op {
	case token.LSS, token.GTR, token.LEQ, token.GEQ:
		p.checkNumber("threshold", x.X)
		p.checkNumber("threshold", x.Y)
	case token.EQL, token.NEQ:
		p.checkValue(wireName(x.X), x.Y)
		p.checkValue(wireName(x.Y), x.X)
	case token.MUL:
		if p.clockUnit(x.Y) {
			p.checkNumber("duration", x.X)
		}
		if p.clockUnit(x.X) {
			p.checkNumber("duration", x.Y)
		}
	}
}

func (p *sourcePolicy) clockUnit(x ast.Expr) bool {
	sel, ok := ast.Unparen(x).(*ast.SelectorExpr)
	if !ok {
		return false
	}
	switch p.selector(sel) {
	case "time.Hour", "time.Minute", "time.Second", "time.Millisecond", "time.Microsecond", "time.Nanosecond":
		return true
	}
	return false
}

func (p *sourcePolicy) checkArguments(x *ast.CallExpr) {
	if len(x.Args) == 0 {
		return
	}
	name := nameOf(x.Fun)
	switch name {
	case "make":
		for _, arg := range x.Args[1:] {
			p.checkNumber("capacity", arg)
		}
	case "min", "max", "clamp":
		for _, arg := range x.Args {
			p.checkNumber("bound", arg)
		}
	case "LimitReader", "NewScannerBuffer", "NewReaderSize", "NewWriterSize", "Grow", "Truncate", "WithMaxBytes":
		p.checkNumber("capacity", x.Args[len(x.Args)-1])
	case "Do":
		if sel, ok := x.Fun.(*ast.SelectorExpr); ok && strings.HasSuffix(p.selector(sel), "/httpbody.Do") {
			p.checkNumber("response limit", x.Args[len(x.Args)-1])
		}
	case "Buffer":
		if len(x.Args) == 2 {
			p.checkNumber("buffer", x.Args[1])
		}
	case "CallRemoteRPC", "callID":
		if len(x.Args) > 2 {
			p.checkWire(name, x.Args[2])
		}
	case "EqualFold":
		if len(x.Args) == 2 {
			p.checkValue(wireName(x.Args[0]), x.Args[1])
			p.checkValue(wireName(x.Args[1]), x.Args[0])
		}
	case "sendRequest", "call", "notify", "subscribe", "dispatch", "emit", "publish", "Emit", "Publish", "Subscribe", "Notify", "Dispatch", "Call":
		for _, arg := range x.Args[:min(2, len(x.Args))] {
			p.checkWire(name, arg)
		}
	}
}

func (p *sourcePolicy) checkNumber(name string, x ast.Expr) {
	switch v := ast.Unparen(x).(type) {
	case *ast.BasicLit:
		if v.Kind != token.INT && v.Kind != token.FLOAT {
			return
		}
		value := constant.MakeFromLiteral(v.Value, v.Kind, 0)
		if constant.Sign(value) == 0 || constant.Compare(value, token.EQL, constant.MakeInt64(1)) {
			return
		}
		p.literal("magic-number", name, v)
	case *ast.CallExpr:
		switch nameOf(v.Fun) {
		case "Duration", "int", "int32", "int64", "uint", "uint32", "uint64", "float32", "float64":
			if len(v.Args) == 1 {
				p.checkNumber(name, v.Args[0])
			}
		}
	case *ast.UnaryExpr:
		if v.Op == token.SUB || v.Op == token.ADD {
			p.checkNumber(name, v.X)
		}
	case *ast.BinaryExpr:
		if v.Op == token.SHL || isNumericSyntax(v) {
			p.checkNumber(name, v.X)
			p.checkNumber(name, v.Y)
		}
	}
}

func isNumericSyntax(x ast.Expr) bool {
	switch expr := ast.Unparen(x).(type) {
	case *ast.BasicLit:
		return expr.Kind == token.INT || expr.Kind == token.FLOAT
	case *ast.BinaryExpr:
		return isNumericSyntax(expr.X) && isNumericSyntax(expr.Y)
	case *ast.UnaryExpr:
		return isNumericSyntax(expr.X)
	}
	return false
}

func (p *sourcePolicy) literal(rule, name string, lit *ast.BasicLit) {
	p.report(rule, lit, fmt.Sprintf("Name the %s value", name))
}
