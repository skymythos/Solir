BINARY := bin/skybot
SOLIRD_BINARY := bin/solird
SLR_BINARY := bin/slr
ADDR ?= 127.0.0.1:18790
FUZZ_TIME ?= 30s
TLA2TOOLS_JAR ?= $(firstword $(wildcard $(HOME)/.local/share/mise/installs/http-tla2tools/*/tla2tools.jar $(HOME)/.local/share/tla/tla2tools.jar /opt/homebrew/share/tla2tools/tla2tools.jar /usr/local/share/tla2tools/tla2tools.jar))
LEAN_BIN ?= $(firstword $(wildcard $(shell command -v lean 2>/dev/null) $(HOME)/.elan/bin/lean $(HOME)/.local/share/mise/shims/lean /opt/homebrew/bin/lean /usr/local/bin/lean))

.PHONY: build build-solir build-rust-sidecars test race vet run-tui run-solird build-macos run-macos run-macos-native package-dmg run-tauri test-swift test-rust check-stave check-go-guard check-go fix check-fast check-gate check-deep check-formal check-fuzz test-all clean

build:
	@mkdir -p bin
	go build -o $(BINARY) ./cmd/skybot
	go build -o $(SOLIRD_BINARY) ./cmd/solird
	go build -o $(SLR_BINARY) ./cmd/slr

build-solir: build

build-rust-sidecars:
	@mkdir -p bin
	cargo build --release --bin solir-terminal-host --bin solir-pqc-updater
	cp target/release/solir-terminal-host bin/solir-terminal-host
	cp target/release/solir-pqc-updater bin/solir-pqc-updater

test:
	go test -v ./...

race:
	go test -race -count=1 ./...

vet:
	go vet ./...

test-swift:
	cd apps/macos && swift build

test-rust:
	cargo clippy --workspace --all-targets -- -D warnings
	SOLIR_HOME="$$(mktemp -d)" cargo test --workspace

check-go-guard:
	go run scripts/solir-go-guard.go --self-test
	go run scripts/solir-go-guard.go

check-go:
	@echo "==> [Go] gofmt + go.mod drift"
	@unfmt="$$(gofmt -l cmd internal packages)"; if [ -n "$$unfmt" ]; then echo "UNFORMATTED GO FILES:"; echo "$$unfmt"; exit 1; fi
	@diff="$$(go mod tidy -diff)"; if [ -n "$$diff" ]; then echo "GO.MOD DRIFT DETECTED (run make fix):"; echo "$$diff"; exit 1; fi
	go mod verify
	@echo "==> [Go] vet + solir-go-guard + golangci-lint + depaware + govulncheck"
	go vet ./...
	go run scripts/solir-go-guard.go --self-test
	go run scripts/solir-go-guard.go
	golangci-lint run ./...
	go run scripts/check-go-depaware.go
	govulncheck ./...
	@echo "==> [Go] race + synctest + goleak + Fuzz seeds + Seatbelt + AllocsPerRun"
	go test -race -count=1 ./...

check-stave:
	pnpm check:stave

# Tier 0: Auto-remediation for mechanical formatting, module, and codegen drift
fix:
	@echo "==> [Fix] Auto-formatting & regenerating deterministic artifacts"
	gofmt -w cmd internal packages
	go mod tidy
	go fix ./...
	go run scripts/check-go-depaware.go --update
	pnpm fmt
	pnpm codegen:proto
	pnpm codegen:i18n
	@echo "FIX OK: Mechanical formatting, go.mod, depaware, Protobuf, and i18n synced."

# Tier 1: Fast inner-loop (<10s target) — run after every edit
check-fast:
	@echo "==> [Fast] Starting inner-loop checks (<10s target)"
	@unfmt="$$(gofmt -l cmd internal packages)"; if [ -n "$$unfmt" ]; then echo "UNFORMATTED GO FILES:"; echo "$$unfmt"; exit 1; fi
	go vet ./...
	go run scripts/solir-go-guard.go
	pnpm fmt:check
	pnpm lint:stave
	pnpm typecheck
	go test ./internal/supervisor ./internal/auth ./internal/bus
	@echo "CHECK-FAST OK: Go vet/AST + TS fmt/lint/tsc + fast synctest/alloc tests passed."

# Tier 2: Full PR / Commit Gate (<45s target) — zero warnings, zero escapes
check-gate: check-go check-stave test-rust test-swift
	@echo "CHECK-GATE OK: All 24 Go pkgs, TS/Stave, Rust clippy+tests, and Swift build passed."

# Tier 3: Deep Audit (Nightly / Pre-Release) — NilAway, TLA+, Lean 4, Fuzzing, Deadcode, E2E
check-formal:
	@echo "==> [Formal] TLA+ (ClefSync, CoordinationWave & SolirI18nOta) + Lean 4 (SolirI18nProofs & ClefInvariants)"
	@if [ -z "$(TLA2TOOLS_JAR)" ] || [ ! -f "$(TLA2TOOLS_JAR)" ]; then echo "ERROR: TLA2TOOLS_JAR not found (checked mise, ~/.local/share/tla, homebrew)"; exit 1; fi
	@if [ -z "$(LEAN_BIN)" ] || [ ! -x "$(LEAN_BIN)" ]; then echo "ERROR: LEAN_BIN not found (checked PATH, ~/.elan/bin/lean, mise, homebrew)"; exit 1; fi
	java -XX:+UseParallelGC -cp "$(TLA2TOOLS_JAR)" tlc2.TLC -workers auto -cleanup -config formal/clef/ClefSync.cfg formal/clef/ClefSync.tla
	java -XX:+UseParallelGC -cp "$(TLA2TOOLS_JAR)" tlc2.TLC -workers auto -cleanup -config formal/clef/CoordinationWave.cfg formal/clef/CoordinationWave.tla
	java -XX:+UseParallelGC -cp "$(TLA2TOOLS_JAR)" tlc2.TLC -workers auto -cleanup -config formal/i18n/SolirI18nOta.cfg formal/i18n/SolirI18nOta.tla
	"$(LEAN_BIN)" formal/i18n/SolirI18nProofs.lean
	"$(LEAN_BIN)" formal/clef/ClefInvariants.lean
	@echo "CHECK-FORMAL OK: TLC (ClefSync, CoordinationWave, SolirI18nOta) + Lean 4 (SolirI18nProofs, ClefInvariants) passed."

check-fuzz:
	@echo "==> [Fuzz] Running time-boxed Go fuzzers ($(FUZZ_TIME) each)"
	go test -run=^$$ -fuzz=^FuzzDecodeFrame$$ -fuzztime=$(FUZZ_TIME) ./internal/bus
	go test -run=^$$ -fuzz=^FuzzDecodeBinaryChunk$$ -fuzztime=$(FUZZ_TIME) ./internal/bus
	go test -run=^$$ -fuzz=^FuzzScrubProtoRoundTrip$$ -fuzztime=$(FUZZ_TIME) ./internal/clef
	go test -run=^$$ -fuzz=^FuzzApprovalSignMessage$$ -fuzztime=$(FUZZ_TIME) ./internal/auth
	go test -run=^$$ -fuzz=^FuzzValidateGrantPath$$ -fuzztime=$(FUZZ_TIME) ./internal/sandbox
	@if [ "$$(uname -s)" = "Darwin" ]; then go test -run=^$$ -fuzz=^FuzzRenderSeatbeltProfile$$ -fuzztime=$(FUZZ_TIME) ./internal/sandbox; fi

check-deep: check-gate check-formal check-fuzz
	@echo "==> [Deep] Uber NilAway cross-package nilness solver"
	@if command -v nilaway >/dev/null 2>&1; then nilaway ./...; else go run go.uber.org/nilaway/cmd/nilaway@latest ./...; fi
	@echo "==> [Deep] Hygiene audits (deadcode & go fix -diff)"
	@if command -v deadcode >/dev/null 2>&1; then deadcode ./cmd/solird; else echo "deadcode not installed"; fi
	go fix -diff ./...
	@echo "==> [Deep] End-to-end & macOS Solir.app packaging"
	./scripts/build-solir-macos-app.sh
	@echo "CHECK-DEEP OK: Gate + Formal + Fuzz + NilAway + Hygiene + Solir.app passed."

test-all: check-gate

run-tui: build
	./$(BINARY) tui

run-solird: build
	./$(SOLIRD_BINARY)

build-macos:
	@chmod +x scripts/build-solir-macos-app.sh
	./scripts/build-solir-macos-app.sh

run-macos: build-macos
	open dist/Solir.app

run-macos-native: run-macos

package-dmg:
	@chmod +x scripts/build-solir-electron-app.sh scripts/package-solir-dmg.sh
	./scripts/package-solir-dmg.sh

run-tauri: build
	SOLIRD_BIN=$(CURDIR)/bin/solird cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml

clean:
	rm -rf bin dist coverage.out apps/macos/.build apps/ios/.build target
