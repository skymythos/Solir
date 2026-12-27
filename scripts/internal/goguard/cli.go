package goguard

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
)

func (policy Policy) Main() {
	rootFlag := flag.String("root", ".", "repository root directory to scan")
	selfTest := flag.Bool("self-test", false, "run negative proof self-tests against synthetic violations")
	machine := flag.Bool("json", false, "print a machine-readable scan report")
	flag.Parse()

	if *selfTest {
		if err := policy.runSelfTests(); err != nil {
			fmt.Fprintf(os.Stderr, "SOLIR-GO-GUARD SELF-TEST FAILED: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("SOLIR-GO-GUARD SELF-TEST OK: Synthetic violation counts match every guard expectation.")
		return
	}

	violations, filesChecked, funcsChecked, err := policy.scanRepository(*rootFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "solir-go-guard error: %v\n", err)
		os.Exit(1)
	}
	if *machine {
		if err := writeReport(violations, filesChecked, funcsChecked); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		if len(violations) > 0 {
			os.Exit(1)
		}
		return
	}
	if len(violations) > 0 {
		for _, v := range violations {
			fmt.Fprintf(os.Stderr, "[%s] %s: %s\n", v.rule, v.pos, v.msg)
		}
		fmt.Fprintf(os.Stderr, "SOLIR-GO-GUARD FAILED: %d violation(s) across %d files.\n", len(violations), filesChecked)
		os.Exit(1)
	}
	fmt.Printf("SOLIR-GO-GUARD OK: %d files, %d functions checked across all Go packages & Clef protos (CC<=%d, lines<=%d, depth<=%d, 0 //nolint, 0 os/exec escapes, 0 test sleeps, 0 critical discards, 0 forbidden timers, 0 timer confirmations, 0 branch chains, 0 magic business limits or raw wire discriminants, 0 guard-else, 0 unproxied-http, 0 secret-proto-fields, 0 unguarded-grantpath, 0 anti-hollowing-wiring, 0 CJK).\n",
		filesChecked, funcsChecked, maxComplexity, maxFuncLines, maxNestingDepth)
}

func writeReport(violations []violation, files, functions int) error {
	type finding struct {
		Rule     string `json:"rule"`
		Location string `json:"location"`
		Message  string `json:"message"`
	}
	report := struct {
		Files     int       `json:"files"`
		Functions int       `json:"functions"`
		Findings  []finding `json:"findings"`
	}{Files: files, Functions: functions, Findings: make([]finding, 0, len(violations))}
	for _, v := range violations {
		report.Findings = append(report.Findings, finding{v.rule, v.pos, v.msg})
	}
	return json.NewEncoder(os.Stdout).Encode(report)
}
