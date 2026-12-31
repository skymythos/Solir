SOLIRD_BINARY := bin/solird
SLR_BINARY := bin/slr
FUZZ_TIME ?= 30s
TLA2TOOLS_JAR ?= $(firstword $(wildcard $(HOME)/.local/share/mise/installs/http-tla2tools/*/tla2tools.jar $(HOME)/.local/share/tla/tla2tools.jar /opt/homebrew/share/tla2tools/tla2tools.jar /usr/local/share/tla2tools/tla2tools.jar))
LEAN_BIN ?= $(firstword $(wildcard $(shell command -v lean 2>/dev/null) $(HOME)/.elan/bin/lean $(HOME)/.local/share/mise/shims/lean /opt/homebrew/bin/lean /usr/local/bin/lean))

.PHONY: build build-updater test race vet run-tui run-solird build-macos run-macos package-dmg run-tauri test-swift test-rust check-stave check-go-guard check-go fix check-fast check-gate check-deep check-formal check-fuzz test-e2e test-cua test-regression clean

build:
	@mkdir -p bin
	go build -o $(SOLIRD_BINARY) ./cmd/solird
	go build -o $(SLR_BINARY) ./cmd/slr

build-updater:
	@mkdir -p bin
	cargo build --release --bin solir-pqc-updater
	cp target/release/solir-pqc-updater bin/solir-pqc-updater

test:
	go test -v ./...

race:
	go test -race -count=1 ./...

vet:
	go vet ./...

.PHONY: test-browser-storage
test-browser-storage:
	@set -eu; home="$$(mktemp -d "$${TMPDIR:-/tmp}/solir-webkit.XXXXXXXX")"; \
	trap 'rm -rf -- "$$home" || exit 1' EXIT; trap 'exit 130' HUP INT TERM; \
	swiftc -warnings-as-errors -target "$$(uname -m)-apple-macos26.0" -parse-as-library apps/desktop/native/browser*.swift apps/desktop/native/tests/BrowserStorageChecks.swift -o "$$home/check"; \
	TMPDIR="$$home" "$$home/check"

.PHONY: test-speech-receipts
test-speech-receipts:
	@set -eu; home="$$(mktemp -d "$${TMPDIR:-/tmp}/solir-speech.XXXXXXXX")"; \
	trap 'rm -rf -- "$$home" || exit 1' EXIT; trap 'exit 130' HUP INT TERM; \
	swiftc -warnings-as-errors -target "$$(uname -m)-apple-macos26.0" -parse-as-library -D SPEECH_RECEIPT_CHECKS apps/desktop/native/solir-speech/Receipt.swift apps/desktop/native/tests/SpeechReceiptChecks.swift -o "$$home/check"; \
	"$$home/check"

.PHONY: test-window-zoom
test-window-zoom:
	@set -eu; home="$$(mktemp -d "$${TMPDIR:-/tmp}/solir-winzoom.XXXXXXXX")"; \
	trap 'rm -rf -- "$$home" || exit 1' EXIT; trap 'exit 130' HUP INT TERM; \
	swiftc -warnings-as-errors -target "$$(uname -m)-apple-macos26.0" -parse-as-library apps/desktop/native/window-zoom.swift apps/desktop/native/tests/WindowZoomChecks.swift -o "$$home/check"; \
	"$$home/check"

test-swift: test-browser-storage test-speech-receipts test-window-zoom
	swiftc -warnings-as-errors -target "$$(uname -m)-apple-macos26.0" -typecheck -parse-as-library apps/desktop/native/macos-glass/*.swift apps/desktop/native/*.swift
	bash scripts/build-solir-speech.sh
	@result="$$(bin/solir-speech transcribe --locale en-US)"; test "$$?" -eq 2 && printf '%s' "$$result" | grep -q '"error":"missing_wav_path"'

test-rust: $(if $(filter check-gate check-deep check-nightly check-isolated,$(MAKECMDGOALS)),check-stave)
	@test -f apps/canvas/dist/index.html || pnpm --filter @solir/canvas build:embed
	cargo clippy --locked --workspace --all-targets -- -D warnings
	@home="$$(mktemp -d "$${TMPDIR:-/tmp}/solir-rust.XXXXXXXX")" || exit 1; trap 'rm -rf -- "$$home"' EXIT; SOLIR_HOME="$$home" cargo test --locked --workspace

check-go-guard:
	go run scripts/solir-go-guard.go --self-test
	go run scripts/solir-go-guard.go

test-go:
	go test -count=1 ./...

check-go: check-go-static test-go

.PHONY: check-go-static check-depaware check-isolated
SOLIR_MODELS := model-clef model-coordination model-i18n
check-isolated: check-go-static check-stave test-rust
	@for target in $(SOLIR_MODELS); do $(MAKE) -f "$(firstword $(MAKEFILE_LIST))" "$$target" || exit 1; done

check-depaware:
	go test -count=1 scripts/check-go-depaware.go scripts/check-go-depaware_test.go
	go run scripts/check-go-depaware.go

check-go-static: check-runner check-depaware
	@echo "==> [Go] gofmt + go.mod drift"
	@unfmt="$$(gofmt -l cmd internal packages)"; if [ -n "$$unfmt" ]; then echo "UNFORMATTED GO FILES:"; echo "$$unfmt"; exit 1; fi
	go mod tidy -diff
	go mod verify
	@echo "==> [Go] vet + solir-go-guard + golangci-lint + depaware + govulncheck"
	go vet ./...
	go run scripts/solir-go-guard.go --self-test
	go run scripts/solir-go-guard.go
	golangci-lint run ./...
	@unused="$$(deadcode ./cmd/...)" || exit 1; if [ -n "$$unused" ]; then printf '%s\n' "$$unused"; exit 1; fi
	govulncheck $(if $(SOLIR_VULN_DB),-db "$(SOLIR_VULN_DB)") ./...

check-stave:
	pnpm check

# Tier 0: Auto-remediation for mechanical formatting, module, and codegen drift
fix:
	@echo "==> [Fix] Auto-formatting & regenerating deterministic artifacts"
	pnpm codegen:proto
	gofmt -w cmd internal packages
	go mod tidy
	go fix ./...
	go run scripts/check-go-depaware.go --update
	pnpm fmt
	pnpm codegen:i18n
	@echo "FIX OK: Mechanical formatting, go.mod, depaware, Protobuf, and i18n synced."

.PHONY: check-runner check-workflow check-nightly check-nilaway test-go model-clef model-coordination model-coordination-faults model-i18n check-tlc check-lean
check-runner:
	python3 -B scripts/test-solir-quality.py

check-workflow: check-runner
	node --test --test-concurrency=2 scripts/workflow.test.mjs scripts/solir-virtual-display.test.mjs scripts/solir-canvas-display.test.mjs

check-fast:
	node scripts/workflow.mjs changed

.PHONY: check-ci check-ci-client check-ci-changes check-ci-policy
check-ci: check-go-guard check-ci-client
check-ci-client: check-ci-changes check-ci-policy check-workflow

check-ci-changes:
	@set -eu; base="$$(bash scripts/workflow-ci-base.sh "$$QUALITY_BASE" "$${DEFAULT_BRANCH:-}")"; \
	git diff --check "$$base" HEAD -- . ':(exclude)packages/protocol/src/generated/**'; \
	node scripts/workflow.mjs changed --base "$$base"

check-ci-policy:
	node scripts/quality.mjs client-policy

check-gate: check-go check-stave test-rust test-swift
	@echo "CHECK-GATE OK: Go, TS/Stave, Tauri/Rust and Swift checks passed."

check-tlc:
	@test -f "$(TLA2TOOLS_JAR)" || { echo "Missing TLA2TOOLS_JAR"; exit 1; }

check-lean:
	@test -x "$(LEAN_BIN)" || { echo "Missing LEAN_BIN"; exit 1; }

model-clef: check-tlc check-lean
	java -XX:+UseParallelGC -cp "$(TLA2TOOLS_JAR)" tlc2.TLC -workers auto -cleanup -config formal/clef/ClefSync.cfg formal/clef/ClefSync.tla
	java -XX:+UseParallelGC -cp "$(TLA2TOOLS_JAR)" tlc2.TLC -workers 2 -cleanup -config formal/clef/RunLifecycle.cfg formal/clef/RunLifecycle.tla
	java -XX:+UseParallelGC -cp "$(TLA2TOOLS_JAR)" tlc2.TLC -workers 2 -cleanup -config formal/clef/DesktopUpdate.cfg formal/clef/DesktopUpdate.tla
	java -XX:+UseParallelGC -cp "$(TLA2TOOLS_JAR)" tlc2.TLC -workers 2 -cleanup -config formal/clef/ResponseHistory.cfg formal/clef/ResponseHistory.tla
	java -XX:+UseParallelGC -cp "$(TLA2TOOLS_JAR)" tlc2.TLC -workers 2 -cleanup -config formal/clef/PromptPrediction.cfg formal/clef/PromptPrediction.tla
	"$(LEAN_BIN)" formal/clef/ClefInvariants.lean

model-coordination: check-tlc check-lean
	python3 -B formal/clef/project_checks.py "$(TLA2TOOLS_JAR)"
	"$(LEAN_BIN)" -DwarningAsError=true formal/clef/Projects.lean

model-coordination-faults: check-tlc
	python3 -B formal/clef/project_checks.py "$(TLA2TOOLS_JAR)" --faults

model-i18n: check-tlc check-lean
	java -XX:+UseParallelGC -cp "$(TLA2TOOLS_JAR)" tlc2.TLC -workers auto -cleanup -config formal/i18n/SolirI18nOta.cfg formal/i18n/SolirI18nOta.tla
	"$(LEAN_BIN)" formal/i18n/SolirI18nProofs.lean

check-formal:
	$(MAKE) model-clef
	$(MAKE) model-coordination
	$(MAKE) model-i18n
	@echo "CHECK-FORMAL OK: TLC and Lean passed."

check-fuzz:
	@echo "==> [Fuzz] Running time-boxed Go fuzzers ($(FUZZ_TIME) each)"
	go test -run=^$$ -fuzz=^FuzzDecodeFrame$$ -fuzztime=$(FUZZ_TIME) ./internal/bus
	go test -run=^$$ -fuzz=^FuzzDecodeBinaryChunk$$ -fuzztime=$(FUZZ_TIME) ./internal/bus
	go test -run=^$$ -fuzz=^FuzzScrubProtoRoundTrip$$ -fuzztime=$(FUZZ_TIME) ./internal/clef
	go test -run=^$$ -fuzz=^FuzzApprovalSignMessage$$ -fuzztime=$(FUZZ_TIME) ./internal/auth
	go test -run=^$$ -fuzz=^FuzzValidateGrantPath$$ -fuzztime=$(FUZZ_TIME) ./internal/sandbox
	@if [ "$$(uname -s)" = "Darwin" ]; then go test -run=^$$ -fuzz=^FuzzRenderSeatbeltProfile$$ -fuzztime=$(FUZZ_TIME) ./internal/sandbox; fi

check-nightly: check-deep race check-fuzz
	pnpm quality:history
	@echo "CHECK-NIGHTLY OK: Deep audit, Race and Fuzz passed."

check-nilaway:
	go run go.uber.org/nilaway/cmd/nilaway@v0.0.0-20261223161700-00f5cfdb2c05 ./...

check-deep: check-gate check-formal
	$(MAKE) check-nilaway
	@echo "==> [Deep] Hygiene audit (go fix -diff)"
	@changes="$$(go fix -diff ./...)" && [ -z "$$changes" ] || { printf '%s\n' "$$changes"; exit 1; }
	@echo "==> [Deep] End-to-end & macOS Solir.app packaging"
	./scripts/build-solir-macos-app.sh
	bash scripts/run-e2e.sh
	@echo "CHECK-DEEP OK: Gate + Formal + NilAway + Hygiene + Solir.app + CLI passed."

test-e2e: build
	pnpm build
	bash scripts/run-e2e.sh
	bash .agents/skills/verify-solir/scripts/prove-solird-live.sh

test-cua:
	bash tests/e2e/cua-lease-runner.sh

test-regression: build
	bash tests/e2e/run-local-regression.sh

run-tui: build
	./$(SLR_BINARY) tui

run-solird: build
	./$(SOLIRD_BINARY)

build-macos:
	./scripts/build-solir-macos-app.sh

run-macos: build-macos
	open dist/Solir.app

package-dmg:
	./scripts/package-solir-dmg.sh

run-tauri: build
	pnpm --filter @solir/canvas build:embed
	bash scripts/build-solir-speech.sh
	SOLIRD_BIN="$(CURDIR)/bin/solird" SOLIR_SPEECH_BIN="$(CURDIR)/bin/solir-speech" cargo run --locked -p solir-desktop-shell

clean:
	rm -rf bin dist coverage.out apps/ios/.build target
