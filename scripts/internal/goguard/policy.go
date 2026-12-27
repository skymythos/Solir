package goguard

import (
	"fmt"
	"go/ast"
	"go/token"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type sourcePolicy struct {
	files    *token.FileSet
	file     string
	packages map[string]string
	findings []violation
}

func checkSourcePolicy(fset *token.FileSet, file string, f *ast.File) []violation {
	p := sourcePolicy{files: fset, file: file, packages: map[string]string{}}
	for _, imp := range f.Imports {
		target, err := strconv.Unquote(imp.Path.Value)
		if err != nil {
			continue
		}
		name := path.Base(target)
		if imp.Name != nil {
			name = imp.Name.Name
		}
		p.packages[name] = target
		if name == "." && slices.Contains([]string{"time", "context", "net", "net/http", "google.golang.org/grpc"}, target) {
			p.report("time-boundary", imp, "Use qualified clock and network imports")
		}
	}
	ast.PreorderStack(f, nil, func(n ast.Node, stack []ast.Node) bool {
		if decl, ok := n.(*ast.GenDecl); ok && decl.Tok == token.CONST {
			if timingOwners[file+":bind"] == "" {
				for expr := range ast.Preorder(decl) {
					if id, ok := expr.(*ast.Ident); ok && budgetType(id.Name) {
						p.report("time-boundary", id, "Define budgets in the deadline owner")
					}
				}
			}
			return false
		}
		p.checkTiming(n, stack)
		p.checkLiterals(n, stack)
		return true
	})
	return p.findings
}

func (p *sourcePolicy) report(rule string, n ast.Node, msg string) {
	p.findings = append(p.findings, violation{rule: rule, pos: formatPos(p.files, p.file, n.Pos()), msg: msg})
}

func enclosingFunction(stack []ast.Node) string {
	for _, n := range slices.Backward(stack) {
		switch fn := n.(type) {
		case *ast.FuncLit:
			return ""
		case *ast.FuncDecl:
			return fn.Name.Name
		}
	}
	return ""
}

func nameOf(expr ast.Expr) string {
	if expr == nil {
		return ""
	}
	switch e := ast.Unparen(expr).(type) {
	case *ast.Ident:
		return e.Name
	case *ast.SelectorExpr:
		return e.Sel.Name
	case *ast.BasicLit:
		if e.Kind == token.STRING {
			value, _ := strconv.Unquote(e.Value)
			return value
		}
	case *ast.IndexExpr:
		return nameOf(e.Index)
	case *ast.CallExpr:
		return strings.TrimPrefix(nameOf(e.Fun), "Get")
	}
	return ""
}

func (p *sourcePolicy) selector(x *ast.SelectorExpr) string {
	pkg, ok := x.X.(*ast.Ident)
	if !ok || pkg.Obj != nil {
		return ""
	}
	return p.packages[pkg.Name] + "." + x.Sel.Name
}

var timerReset = regexp.MustCompile("(?i)(timer|ticker)$")

func (p *sourcePolicy) timingOperation(x *ast.SelectorExpr) string {
	key := p.selector(x)
	switch key {
	case "context.WithTimeout", "context.WithDeadline", "context.WithTimeoutCause", "context.WithDeadlineCause", "time.After", "time.Sleep", "time.AfterFunc", "time.Tick", "time.NewTicker", "time.NewTimer", "net.DialTimeout", "net/http.TimeoutHandler", "google.golang.org/grpc.WithTimeout":
		return key
	}
	switch x.Sel.Name {
	case "SetDeadline", "SetReadDeadline", "SetWriteDeadline", "SetTimeout", "SetReadTimeout", "SetWriteTimeout":
		return x.Sel.Name
	case "Reset":
		if timerReset.MatchString(nameOf(x.X)) {
			return x.Sel.Name
		}
	}
	return ""
}

var timingField = regexp.MustCompile("(?i)^(?:(?:ReadHeader|Read|Write|Dial|Idle|TLSHandshake|ResponseHeader|ExpectContinue|Client|Request|Handshake|Connect|Socket)[_-]?)?(?:Timeout|Deadline)(?:[_-]?(?:Ms|Millis|Milliseconds|Seconds|At))?$")

func (p *sourcePolicy) checkTiming(n ast.Node, stack []ast.Node) {
	switch x := n.(type) {
	case *ast.SelectorExpr:
		op := p.timingOperation(x)
		if op != "" {
			p.requireOwner(op, x, stack)
		}
	case *ast.KeyValueExpr:
		field := nameOf(x.Key)
		if timingField.MatchString(field) {
			p.requireOwner(field, x, stack)
		}
	case *ast.AssignStmt:
		for _, target := range x.Lhs {
			switch target.(type) {
			case *ast.SelectorExpr, *ast.IndexExpr:
				if name := nameOf(target); timingField.MatchString(name) {
					p.requireOwner(name, target, stack)
				}
			}
		}
	case *ast.CallExpr:
		if budgetType(nameOf(x.Fun)) {
			p.report("time-boundary", x, "Select a named operation budget at the owning boundary")
		}
	case *ast.IfStmt:
		if p.elapsed(x.Cond) {
			p.checkElapsedReturn(x.Body)
		}
	case *ast.CommClause:
		if p.isTimerReceive(x.Comm) {
			p.checkTimerResult(x.Body)
		}
	case *ast.BlockStmt:
		for i, stmt := range x.List {
			if p.isTimerReceive(stmt) && i+1 < len(x.List) {
				p.checkTimerResult(x.List[i+1 : i+2])
			}
		}
	}
}

func budgetType(name string) bool {
	switch name {
	case "gatewayBudget", "probeBudget", "workerBudget", "tunnelBudget", "hostBudget", "gitBudget":
		return true
	}
	return false
}

func (p *sourcePolicy) requireOwner(operation string, n ast.Node, stack []ast.Node) {
	owner := p.file + ":" + enclosingFunction(stack)
	if slices.Contains(strings.Fields(timingOwners[owner]), operation) {
		return
	}
	p.report("time-boundary", n, fmt.Sprintf("%s must be owned by a transport, expiry or scheduling boundary", operation))
}

var timingOwners = map[string]string{
	"internal/hooks/parser.go:buildHookDefinition":                            "TimeoutMs",
	"internal/tools/update_checker.go:defaultToolUpdateHTTPClient":            "Timeout",
	"internal/hooks/types.go:toProtoHookEntry":                                "TimeoutMs",
	"internal/hooks/yaml.go:applyYAMLTimeoutField":                            "TimeoutMs",
	"cmd/slr/client.go:dialClef":                                              "net.DialTimeout",
	"cmd/slr/client.go:call":                                                  "SetDeadline",
	"cmd/solird/main.go:runInstanceLockHeartbeat":                             "time.NewTicker",
	"internal/automations/precheck.go:precheckContext":                        "context.WithTimeout",
	"internal/bridgeindex/store.go:ensureOpen":                                "Timeout",
	"internal/clef/coordinator_uds.go:startCoordinatorHTTPUnix":               "ReadHeaderTimeout",
	"internal/clef/deadlines.go:bind":                                         "context.WithTimeout",
	"internal/clef/deadlines.go:approvalContext":                              "context.WithDeadline",
	"internal/clef/session_prediction.go:offerPrediction":                     "time.AfterFunc",
	"internal/connector/deadlines.go:bind":                                    "context.WithTimeout",
	"internal/connector/manager.go:NewManager":                                "Timeout",
	"internal/connector/tunnel.go:heartbeatLoop":                              "time.NewTicker",
	"internal/connector/tunnel.go:waitForReconnect":                           "time.NewTimer",
	"internal/hooks/engine.go:hookContext":                                    "context.WithTimeout",
	"internal/mcp/server.go:newSocketClient":                                  "Timeout",
	"internal/navigation/pool.go:release":                                     "time.AfterFunc",
	"internal/plugins/connection_loop.go:reconnect":                           "time.NewTimer",
	"internal/plugins/feishulark/ws_loop.go:runPingLoop":                      "time.NewTicker",
	"internal/plugins/github/client.go:NewClient":                             "Timeout",
	"internal/plugins/github/runtime.go:watchLoop":                            "time.NewTicker",
	"internal/plugins/transport.go:NewIMClient":                               "Timeout",
	"internal/plugins/viewers.go:viewerContext":                               "context.WithTimeout",
	"internal/projects/deadlines.go:bind":                                     "context.WithTimeout",
	"internal/runtime/adapters/acp_worker.go:releaseTurn":                     "time.AfterFunc",
	"internal/runtime/adapters/deadlines.go:bind":                             "context.WithTimeout",
	"internal/runtime/adapters/deadlines.go:predictionExpiry":                 "time.AfterFunc",
	"internal/sandbox/deadlines.go:bind":                                      "context.WithTimeout",
	"internal/sandbox/deadlines.go:commandContext":                            "context.WithTimeout",
	"internal/sandbox/internal/retirement/retire_unix.go:waitUnixTargetsExit": "time.NewTimer time.NewTicker",
	"internal/sandbox/pqc_updater_runner.go:FetchRemoteUpdaterManifest":       "Timeout",
	"internal/sandbox/proxy.go:dialUpstreamSafe":                              "Timeout",
	"internal/sandbox/proxy.go:DialPublicTCP":                                 "Timeout",
	"internal/sandbox/proxy.go:StartNetworkProxy":                             "ReadHeaderTimeout",
	"internal/sandbox/proxy.go:HTTPClient":                                    "Timeout",
	"internal/sandbox/pty_stream.go:waitLoop":                                 "time.NewTimer",
	"internal/sandbox/pty_stream.go:armScrubTimer":                            "time.NewTimer Reset",
	"internal/sandbox/relay.go:NewToolRelay":                                  "ReadHeaderTimeout",
	"internal/sessionlog/index.go:ensureIndexDBLocked":                        "Timeout",
	"internal/tools/deadlines.go:bind":                                        "context.WithTimeout",
	"internal/ws/dial.go:Dial":                                                "Timeout",
}
