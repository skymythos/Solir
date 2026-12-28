//go:build ignore

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestArchitectureSpecificDependencies(t *testing.T) {
	t.Chdir(t.TempDir())
	t.Setenv("GOWORK", "off")
	t.Setenv("GOPROXY", "off")
	for file, source := range map[string]string{
		"go.mod":                  "module example.org/fixture\n",
		"cmd/solird/main.go":      "package main\nfunc main() {}\n",
		"cmd/solird/cpu_amd64.go": "package main\nimport _ \"example.org/fixture/intel\"\n",
		"cmd/solird/cpu_arm64.go": "package main\nimport _ \"example.org/fixture/apple\"\n",
		"intel/cpu.go":            "package intel\n",
		"apple/cpu.go":            "package apple\n",
	} {
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(source), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	manifest, violations, err := inspectSolirdDeps()
	if err != nil || len(violations) != 0 {
		t.Fatalf("inspection failed: %v %v", err, violations)
	}
	want := "example.org/fixture/apple [arm64]\nexample.org/fixture/cmd/solird\nexample.org/fixture/intel [amd64]\n"
	if !strings.HasSuffix(manifest, want) {
		t.Fatalf("wrong target coverage:\n%s", manifest)
	}
}

func TestDependencyPolicyPerTarget(t *testing.T) {
	listing := strings.Join([]string{
		"runtime|true|unsafe,C",
		"example.org/library|false|C",
		modulePrefix + "internal/trusted/pb|false|unsafe",
		modulePrefix + "internal/service|false|fmt,unsafe",
	}, "\n")
	packages := make(map[string][]string)
	for _, arch := range []string{"amd64", "arm64"} {
		issues, err := recordDeps(packages, arch, listing)
		if err != nil {
			t.Fatal(err)
		}
		if len(issues) != 2 || !strings.HasPrefix(issues[0], arch+": unauthorized cgo") ||
			!strings.HasPrefix(issues[1], arch+": unauthorized unsafe") {
			t.Fatalf("wrong findings: %v", issues)
		}
	}
	if len(packages) != 1 || len(packages["example.org/library"]) != 2 {
		t.Fatalf("wrong external dependencies: %v", packages)
	}
}

func TestInvalidDependencyListing(t *testing.T) {
	for _, listing := range []string{"", "truncated", "|false|", "pkg|unknown|", "pkg|false|\npkg|false|"} {
		if _, err := recordDeps(make(map[string][]string), "amd64", listing); err == nil {
			t.Fatalf("accepted invalid dependency listing %q", listing)
		}
	}
}
