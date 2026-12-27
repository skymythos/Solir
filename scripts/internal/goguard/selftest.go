package goguard

import (
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
)

func buildSelfTestFixtures() map[string]string {
	out := buildCoreSelfTestFixtures()
	out["internal/clef/long.go"] = "package clef\nfunc long(x int)int{\n" + strings.Repeat("x++\n", maxFuncLines) + "return x\n}"
	out["internal/clef/complex.go"] = "package clef\nfunc complex(x int)int{\n" + strings.Repeat("if x>0{x--}\n", maxComplexity) + "return x\n}"
	out["internal/clef/invalid_policy.go"] = `package clef
import (
 clock "time"
 times "context"
)
func delayed(ctx times.Context,timer *clock.Timer)bool{
 cut := times.WithDeadline
 clock.Sleep(clock.Second)
 select{case <-timer.C:return true}
}
func magic(attempts int) {
 if attempts>=3 {return}
 if attempts==0 {} else if attempts==1 {} else if attempts<0 {} else if attempts!=0 {}
 status:="running"
}
`
	maps.Copy(out, buildStage1SelfTestFixtures())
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
				if x > maxDepth {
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
	return &http.Client{Transport: rt}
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
func (fakeEngines) ValidateCron() {}
func (fakeEngines) IssueGrant() {}
func (fakeEngines) RunWorker() {}
func (fakeEngines) RegisterGate() {}
func (fakeEngines) SearchSessions() {}
func wireSixOfSeven(e fakeEngines) {
	e.hooksEngine.Dispatch()
	e.ValidateCron()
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

func (policy Policy) runSelfTests() error {
	tmp, err := os.MkdirTemp("", "solir-guard-selftest-*")
	if err != nil {
		return err
	}
	defer func() {
		if err := os.RemoveAll(tmp); err != nil {
			fmt.Fprintf(os.Stderr, "remove guard fixtures: %v\n", err)
		}
	}()

	for rel, content := range buildSelfTestFixtures() {
		full := filepath.Join(tmp, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(full, []byte(content), 0o600); err != nil {
			return err
		}
	}

	got, _, _, err := policy.scanRepository(tmp)
	if err != nil {
		return err
	}
	counts := map[string]int{}
	for _, v := range got {
		counts[v.rule]++
	}
	expected := map[string]int{
		"time-boundary":                  3,
		"timer-success":                  1,
		"magic-number":                   2,
		"wire-literal":                   1,
		"branch-chain":                   1,
		"complexity":                     1,
		"func-lines":                     1,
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
