package goguard

import (
	"go/parser"
	"go/token"
	"slices"
	"testing"
)

func policyRules(t *testing.T, path, body string) []string {
	t.Helper()
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, path, "package example\n"+body, 0)
	if err != nil {
		t.Fatal(err)
	}
	findings := checkSourcePolicy(fset, path, f)
	metrics, _ := checkFuncMetricsAndGuards(fset, path, f)
	var got []string
	for _, v := range append(findings, metrics...) {
		got = append(got, v.rule)
	}
	return got
}

func TestSourcePolicyRejectsRegressions(t *testing.T) {
	const path = "internal/clef/feature.go"
	for _, tt := range []struct{ rule, source string }{
		{"time-boundary", `import c "context"
 func request(){c.WithTimeout(parent,policy)}`},
		{"time-boundary", `import t "time"
 var start=t.NewTimer`},
		{"time-boundary", `import . "time"
 func request(){Sleep(backoff)}`},
		{"time-boundary", `const broad=gatewayBudget(999)`},
		{"time-boundary", `func handler(){conn.SetWriteDeadline(until)}`},
		{"time-boundary", `func handler(){connection.Timeout=limit}`},
		{"time-boundary", `func handler(){options["timeout"]=delay}`},
		{"time-boundary", `var raw=Client{Timeout:delay}`},
		{"time-boundary", `var raw=map[string]any{"timeout_ms":duration}`},
		{"time-boundary", `import h "net/http"
 func run(){h.TimeoutHandler(serve,deadline,msg)}`},
		{"wire-literal", `func route(){if event.Kind=="open" { launch() }}`},
		{"magic-number", `var config=Options{Max:64}`},
		{"timer-success", `func finish() error{select {case <-timer.C:return nil}}`},
		{"magic-number", `func retry(){for range 7{try()}}`},
		{"magic-number", `func read(){b:=make(chan int,0x100)}`},
		{"magic-number", `func compare(){if len(raw)>2_000{return}}`},
		{"magic-number", `func defaultPolicy(){var maxAttempts=3}`},
		{"wire-literal", `func update(){s.Status="succeeded"}`},
		{"wire-literal", `func route(){switch strings.TrimSpace(packet.Method){case "init":return}}`},
		{"wire-literal", `func submit(){client.CallRemoteRPC(ctx,id,"run",args)}`},
		{"wire-literal", `var raw=Frame{Type:"done"}`},
		{"branch-chain", `func pick(){if a{}else if b{}else if c{}else if d{}}`},
		{"guard-clause-else", `func pick(){if a{return}else{other()}}`},
	} {
		if got := policyRules(t, path, tt.source); !slices.Contains(got, tt.rule) {
			t.Errorf("%s missed in %s, got %v", tt.rule, tt.source, got)
		}
	}
}

func TestDeadlineOwnerIsSpecificAndNamed(t *testing.T) {
	const file = "internal/clef/deadlines.go"
	for _, tt := range []struct {
		body string
		want []string
	}{
		{`func (limit gatewayBudget) bind(){context.WithTimeout(parent,time.Duration(limit))}`, nil},
		{`func other(){context.WithTimeout(parent,limit)}`, []string{"time-boundary"}},
		{`func (limit gatewayBudget) bind(){context.WithTimeout(parent,32*time.Second)}`, []string{"magic-number"}},
		{`func (limit gatewayBudget) bind(){time.Sleep(delay)}`, []string{"time-boundary"}},
		{`const maxRetries=3
 const connected="connected"
 func maybe(){if a{send()}else if b{stop()}else if c{close()}else{wait()};if attempts>maxRetries{return};s.Status=connected;select{case <-timer.C:return ErrExpired;case <-ack:return nil}}`, nil},
	} {
		got := policyRules(t, file, "import (\"context\";\"time\")\n"+tt.body)
		if !slices.Equal(got, tt.want) {
			t.Errorf("%s: got %v, want %v", tt.body, got, tt.want)
		}
	}
}

func TestNoTestSleepUnderAliases(t *testing.T) {
	for _, tt := range []struct {
		body string
		want int
	}{
		{`import clock "time"
 func check(){wait:=clock.Sleep;wait(period)}`, 1},
		{`import . "time"
 func check(){Sleep(period)}`, 1},
		{`import (clock "time"; bubble "testing/synctest")
 func check(){bubble.Test(t,func(t *testing.T){clock.Sleep(period)});clock.Sleep(period)}`, 1},
		{`import clock "time"
 func check(){clock:=local;clock.Sleep(period)}`, 0},
	} {
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, "sample_test.go", "package sample\n"+tt.body, 0)
		if err != nil {
			t.Fatal(err)
		}
		if got := len(checkNoTestSleep(fset, "sample_test.go", f)); got != tt.want {
			t.Errorf("got %d violations want %d for %s", got, tt.want, tt.body)
		}
	}
}

func TestTimerConfirmationsRequireEvidence(t *testing.T) {
	for _, body := range []string{
		`<-timer.C;return true`,
		`select{case <-expiryTimer.C: if waiting {return nil} }`,
		`select{case <-timer.C: result<-Reply{OK:true}}`,
		`select{case <-ticker.C: result.Ready=true}`,
	} {
		if findings := policyRules(t, "internal/clef/task.go", "func wait(){"+body+"}"); !slices.Contains(findings, "timer-success") {
			t.Errorf("timer confirmation missed: %s", body)
		}
	}
	if findings := policyRules(t, "internal/clef/task.go", "func wait(){select{case <-timer.C:return false,nil;case <-ack:return true,nil}}"); len(findings) > 0 {
		t.Fatal(findings)
	}
}

func TestElapsedTimeCannotConfirmButGracefulShutdownCanFinish(t *testing.T) {
	const path = "internal/clef/feature.go"
	const imports = "import (\"context\";\"time\";\"errors\")\n"
	for _, body := range []string{
		"ctx,cancel:=projectScriptBudget.bind(parent);defer cancel();select{case <-ctx.Done():return nil}",
		"ctx,cancel:=context.WithTimeout(parent,period);defer cancel();select{case <-ctx.Done():return true}",
		"t:=time.NewTimer(period);select{case <-t.C:return true}",
		"due:=time.After(period);<-due;return nil",
		"if time.Since(start) >= span {return true}",
		"if time.Until(deadline) <= 0 {return nil}",
		"if time.Now().After(until) {reply.OK=true}",
		"if errors.Is(err,context.DeadlineExceeded){return true,nil}",
		"if err==context.DeadlineExceeded{return Reply{OK:true}}",
	} {
		if got := policyRules(t, path, imports+"func call(){"+body+"}"); !slices.Contains(got, "timer-success") {
			t.Errorf("missed %s with %v", body, got)
		}
	}
	for _, body := range []string{
		"ctx,cancel:=projectScriptBudget.bind(parent);defer cancel();select{case <-ctx.Done():return ctx.Err();case <-ack:return nil}",
		"if errors.Is(err,context.DeadlineExceeded){return -1,true,nil}",
		"select{case <-ctx.Done():return nil}",
		"if time.Since(last)>=refreshPeriod {refresh()}",
	} {
		if got := policyRules(t, path, imports+"func run(){"+body+"}"); len(got) > 0 {
			t.Errorf("rejected %s with %v", body, got)
		}
	}
}
