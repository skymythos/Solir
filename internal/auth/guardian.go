package auth

import (
	"bufio"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

type GuardianDecisionKind string

const (
	GuardianAllowLowRisk  GuardianDecisionKind = "low_risk_allow"
	GuardianEscalateHuman GuardianDecisionKind = "escalate_human"
	GuardianDeny          GuardianDecisionKind = "deny"
)

const (
	maxGuardianReceipts          = 1000
	auditStampDomainPrefix       = "solir.audit.v1|"
	humanOverrideRationalePrefix = "human_override_for="
)

type GuardianPolicy struct {
	Enabled                     bool `json:"enabled"`
	AllowLowRiskWorkspaceReads  bool `json:"allowLowRiskWorkspaceReads"`
	AllowLowRiskWorkspaceWrites bool `json:"allowLowRiskWorkspaceWrites"`
}

type GuardianActionInput struct {
	AgentMode         string `json:"-"`
	WorkspaceBound    bool   `json:"-"`
	DelegatedDispatch bool   `json:"-"`
	SessionID         string `json:"sessionId"`
	ProjectID         string `json:"projectId"`
	ActionKind        string `json:"actionKind"`
	TargetResource    string `json:"targetResource"`
	Command           string `json:"command"`
	Transport         string `json:"transport"`
	ProtectedPath     bool   `json:"protectedPath"`
	Destructive       bool   `json:"destructive"`
}

type AuditReceipt struct {
	ReceiptID      string               `json:"receiptId"`
	SessionID      string               `json:"sessionId"`
	ProjectID      string               `json:"projectId"`
	ActionKind     string               `json:"actionKind"`
	TargetResource string               `json:"targetResource"`
	RiskLevel      string               `json:"riskLevel"`
	Decision       GuardianDecisionKind `json:"decision"`
	Reviewer       string               `json:"reviewer"`
	Rationale      string               `json:"rationale"`
	ServerStampHex string               `json:"serverStampHex"`
	CreatedAt      string               `json:"createdAt"`
}

type canonicalAuditReceipt struct {
	ReceiptID      string               `json:"receiptId"`
	SessionID      string               `json:"sessionId"`
	ProjectID      string               `json:"projectId"`
	ActionKind     string               `json:"actionKind"`
	TargetResource string               `json:"targetResource"`
	RiskLevel      string               `json:"riskLevel"`
	Decision       GuardianDecisionKind `json:"decision"`
	Reviewer       string               `json:"reviewer"`
	Rationale      string               `json:"rationale"`
	CreatedAt      string               `json:"createdAt"`
}

type Guardian struct {
	mu            sync.RWMutex
	trust         *TrustAuthority
	receiptsPath  string
	policyPath    string
	policy        GuardianPolicy
	agents        AgentPreferences
	receipts      []AuditReceipt
	receiptsByID  map[string]AuditReceipt
	overriddenIDs map[string]bool
}

var destructiveCommandSubstrings = []struct {
	pattern string
	reason  string
}{
	{pattern: "rm -rf", reason: "recursive force deletion is a kernel redline"},
	{pattern: "rm -fr", reason: "recursive force deletion is a kernel redline"},
	{pattern: "chmod 777", reason: "world-writable chmod 777 is a kernel redline"},
	{pattern: "chmod -r 777", reason: "recursive world-writable chmod 777 is a kernel redline"},
	{pattern: "curl | sh", reason: "piped remote script execution is a kernel redline"},
	{pattern: "wget | sh", reason: "piped remote script execution is a kernel redline"},
	{pattern: "mkfs", reason: "filesystem formatting is a kernel redline"},
	{pattern: "dd if=", reason: "raw block write via dd is a kernel redline"},
	{pattern: "git push --force", reason: "force git push is a kernel redline"},
	{pattern: "git reset --hard", reason: "hard git reset is a kernel redline"},
}

func (t *TrustAuthority) SignAuditPayload(payload []byte) string {
	if t == nil || len(t.privKey) != ed25519.PrivateKeySize {
		return ""
	}
	msg := buildAuditStampMessage(payload)
	sig := ed25519.Sign(t.privKey, msg)
	return hex.EncodeToString(sig)
}

func (t *TrustAuthority) VerifyAuditPayload(payload []byte, sigHex string) bool {
	if t == nil || len(t.pubKey) != ed25519.PublicKeySize {
		return false
	}
	sig, err := hex.DecodeString(strings.TrimSpace(sigHex))
	if err != nil || len(sig) != ed25519.SignatureSize {
		return false
	}
	msg := buildAuditStampMessage(payload)
	return ed25519.Verify(t.pubKey, msg, sig)
}

func OpenGuardian(solirHome string, trust *TrustAuthority) (*Guardian, error) {
	home := strings.TrimSpace(solirHome)
	if home == "" {
		return nil, errors.New("solir home directory is required")
	}
	if trust == nil {
		return nil, errors.New("trust authority is required")
	}
	metaDir := filepath.Join(home, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, fmt.Errorf("create guardian meta dir: %w", err)
	}
	g := &Guardian{
		trust:         trust,
		receiptsPath:  filepath.Join(metaDir, "audit_receipts.jsonl"),
		policyPath:    filepath.Join(metaDir, "guardian_policy.json"),
		receipts:      make([]AuditReceipt, 0, 64),
		receiptsByID:  make(map[string]AuditReceipt),
		overriddenIDs: make(map[string]bool),
	}
	if err := g.loadPolicy(); err != nil {
		return nil, err
	}
	if err := g.loadReceipts(); err != nil {
		return nil, err
	}
	return g, nil
}

func IsKernelRedline(in GuardianActionInput) (bool, string) {
	transport := strings.ToLower(strings.TrimSpace(in.Transport))
	if transport != "" && transport != "unix-socket" && transport != "named-pipe" {
		return true, fmt.Sprintf("non-local transport %q is a kernel redline", transport)
	}
	actionKind := strings.ToLower(strings.TrimSpace(in.ActionKind))
	if in.ProtectedPath || actionKind == "protected_path" {
		return true, "protected host path is a kernel redline"
	}
	if redline, reason := isRedlineActionKind(actionKind); redline {
		return true, reason
	}
	if in.Destructive {
		return true, "destructive action is a kernel redline"
	}
	return matchesDestructiveCommand(in.Command)
}

func (g *Guardian) Evaluate(in GuardianActionInput) (AuditReceipt, error) {
	if g == nil || g.trust == nil {
		return AuditReceipt{}, errors.New("guardian is not initialized")
	}
	receiptID, err := newReceiptID()
	if err != nil {
		return AuditReceipt{}, err
	}

	g.mu.Lock()
	defer g.mu.Unlock()

	riskLevel, decision, reviewer, rationale := classifyGuardianAction(in, g.policy)
	receipt := AuditReceipt{
		ReceiptID:      receiptID,
		SessionID:      strings.TrimSpace(in.SessionID),
		ProjectID:      strings.TrimSpace(in.ProjectID),
		ActionKind:     strings.ToLower(strings.TrimSpace(in.ActionKind)),
		TargetResource: strings.TrimSpace(in.TargetResource),
		RiskLevel:      riskLevel,
		Decision:       decision,
		Reviewer:       reviewer,
		Rationale:      rationale,
		CreatedAt:      time.Now().UTC().Format(time.RFC3339),
	}
	return g.signAndPersistLocked(receipt)
}

func (g *Guardian) RecordHumanOverride(receiptID, comment string) (AuditReceipt, error) {
	if g == nil || g.trust == nil {
		return AuditReceipt{}, errors.New("guardian is not initialized")
	}
	cleanID := strings.TrimSpace(receiptID)
	if cleanID == "" {
		return AuditReceipt{}, errors.New("receipt id is required")
	}
	newID, err := newReceiptID()
	if err != nil {
		return AuditReceipt{}, err
	}

	g.mu.Lock()
	defer g.mu.Unlock()

	orig, ok := g.receiptsByID[cleanID]
	if !ok {
		return AuditReceipt{}, fmt.Errorf("audit receipt %q not found", cleanID)
	}
	if orig.Reviewer == "human_override" {
		return AuditReceipt{}, fmt.Errorf("audit receipt %q is already a human override", cleanID)
	}
	if g.overriddenIDs[cleanID] {
		return AuditReceipt{}, fmt.Errorf("audit receipt %q has already been overridden", cleanID)
	}

	overrideReceipt := AuditReceipt{
		ReceiptID:      newID,
		SessionID:      orig.SessionID,
		ProjectID:      orig.ProjectID,
		ActionKind:     orig.ActionKind,
		TargetResource: orig.TargetResource,
		RiskLevel:      orig.RiskLevel,
		Decision:       GuardianAllowLowRisk,
		Reviewer:       "human_override",
		Rationale:      formatHumanOverrideRationale(cleanID, strings.TrimSpace(comment)),
		CreatedAt:      time.Now().UTC().Format(time.RFC3339),
	}
	return g.signAndPersistLocked(overrideReceipt)
}

func (g *Guardian) Policy() GuardianPolicy {
	if g == nil {
		return GuardianPolicy{}
	}
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.policy
}

func (g *Guardian) SetPolicy(p GuardianPolicy) error {
	if g == nil {
		return errors.New("guardian is not initialized")
	}
	g.mu.Lock()
	defer g.mu.Unlock()

	settings := legacyPreferences(p)
	settings.Revision = g.agents.Revision
	for key, value := range g.agents.Modes {
		if strings.Contains(key, ":") {
			settings.Modes[key] = value
		}
	}
	return g.savePreferencesLocked(p, settings)

}

func (g *Guardian) ListReceipts(limit int, sessionID string) []AuditReceipt {
	if g == nil {
		return []AuditReceipt{}
	}
	if limit <= 0 || limit > maxGuardianReceipts {
		limit = maxGuardianReceipts
	}
	filterSession := strings.TrimSpace(sessionID)

	g.mu.RLock()
	defer g.mu.RUnlock()

	out := make([]AuditReceipt, 0, min(limit, len(g.receipts)))
	for _, r := range slices.Backward(g.receipts) {

		if filterSession != "" && r.SessionID != filterSession {
			continue
		}
		out = append(out, r)
		if len(out) >= limit {
			break
		}
	}
	return out
}

func (g *Guardian) VerifyReceipt(r AuditReceipt) bool {
	if g == nil || g.trust == nil {
		return false
	}
	if strings.TrimSpace(r.ReceiptID) == "" || strings.TrimSpace(r.ServerStampHex) == "" {
		return false
	}
	canonical, err := canonicalAuditReceiptBytes(r)
	if err != nil {
		return false
	}
	return g.trust.VerifyAuditPayload(canonical, r.ServerStampHex)
}

func (g *Guardian) signAndPersistLocked(receipt AuditReceipt) (AuditReceipt, error) {
	canonical, err := canonicalAuditReceiptBytes(receipt)
	if err != nil {
		return AuditReceipt{}, fmt.Errorf("encode canonical audit receipt: %w", err)
	}
	stamp := g.trust.SignAuditPayload(canonical)
	if stamp == "" {
		return AuditReceipt{}, errors.New("failed to sign audit receipt")
	}
	receipt.ServerStampHex = stamp

	rawLine, err := json.Marshal(receipt)
	if err != nil {
		return AuditReceipt{}, fmt.Errorf("encode audit receipt jsonl: %w", err)
	}
	rawLine = append(rawLine, '\n')
	if err := appendJSONLine0600(g.receiptsPath, rawLine); err != nil {
		return AuditReceipt{}, err
	}
	g.recordReceiptInMemoryLocked(receipt)
	return receipt, nil
}

func (g *Guardian) recordReceiptInMemoryLocked(receipt AuditReceipt) {
	if origID := extractOverrideTarget(receipt); origID != "" {
		g.overriddenIDs[origID] = true
	}
	if len(g.receipts) >= maxGuardianReceipts {
		evicted := g.receipts[0]
		copy(g.receipts, g.receipts[1:])
		g.receipts[len(g.receipts)-1] = receipt
		delete(g.receiptsByID, evicted.ReceiptID)
		g.receiptsByID[receipt.ReceiptID] = receipt
		return
	}
	g.receipts = append(g.receipts, receipt)
	g.receiptsByID[receipt.ReceiptID] = receipt
}

func (g *Guardian) loadPolicy() error {
	raw, err := os.ReadFile(g.policyPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read guardian policy: %w", err)
	}
	var policy savedGuardian
	if err := json.Unmarshal(raw, &policy); err != nil {
		return fmt.Errorf("decode guardian policy: %w", err)
	}
	g.policy = policy.GuardianPolicy
	g.agents = policy.AgentPreferences
	if g.agents.Revision == 0 {
		g.agents = legacyPreferences(g.policy)
	}
	return nil
}

func (g *Guardian) loadReceipts() error {
	f, err := os.Open(g.receiptsPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("open audit receipts log: %w", err)
	}
	defer func() {
		_ = f.Close()
	}()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var receipt AuditReceipt
		if err := json.Unmarshal([]byte(line), &receipt); err != nil {
			return fmt.Errorf("decode audit receipt: %w", err)
		}
		if !g.VerifyReceipt(receipt) {
			return errors.New("invalid audit receipt signature")
		}
		g.recordReceiptInMemoryLocked(receipt)
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("scan audit receipts log: %w", err)
	}
	return nil
}

func (in GuardianActionInput) localDispatch() bool {
	return in.DelegatedDispatch && in.ActionKind == "execute" && (in.Transport == "unix-socket" || in.Transport == "named-pipe")
}

func classifyGuardianAction(
	in GuardianActionInput,
	policy GuardianPolicy,
) (string, GuardianDecisionKind, string, string) {
	if redline, reason := IsKernelRedline(in); redline {
		return "critical", GuardianEscalateHuman, "kernel_redline", reason
	}
	actionKind := strings.ToLower(strings.TrimSpace(in.ActionKind))
	if in.AgentMode == AgentAsk {
		return scopedDecision(in)
	}
	if in.localDispatch() {
		return "low", GuardianAllowLowRisk, "guardian", "local coordinator dispatch authorized for this run"
	}
	if in.AgentMode != "" {
		return scopedDecision(in)
	}
	return legacyDecision(actionKind, policy)
}
func legacyDecision(actionKind string, policy GuardianPolicy) (string, GuardianDecisionKind, string, string) {
	isWorkspaceOp := actionKind == "workspace_read" || actionKind == "workspace_write"
	if !policy.Enabled {
		risk := "high"
		if isWorkspaceOp {
			risk = "low"
		}
		return risk, GuardianEscalateHuman, "kernel_redline", "guardian disabled; escalating to human approval"
	}
	if actionKind == "workspace_read" && policy.AllowLowRiskWorkspaceReads {
		return "low", GuardianAllowLowRisk, "guardian", "guardian allowed low-risk workspace read"
	}
	if actionKind == "workspace_write" && policy.AllowLowRiskWorkspaceWrites {
		return "low", GuardianAllowLowRisk, "guardian", "guardian allowed low-risk workspace write"
	}
	if isWorkspaceOp {
		return "low", GuardianEscalateHuman, "guardian", "guardian policy disallows auto-approval for workspace action"
	}
	return "high", GuardianEscalateHuman, "guardian", "action outside guardian low-risk scope; escalating to human approval"
}

func isRedlineActionKind(actionKind string) (bool, string) {
	switch actionKind {
	case "network_egress":
		return true, "network egress is a kernel redline"
	case "network_elevation":
		return true, "network elevation is a kernel redline"
	case "pty_write_stdin":
		return true, "pty stdin write is a kernel redline"
	case "hook_exec":
		return true, "lifecycle hook execution is a kernel redline"
	case "plugin_update":
		return true, "plugin manifest update is a kernel redline"
	default:
		return false, ""
	}
}

func matchesDestructiveCommand(rawCmd string) (bool, string) {
	collapsed := strings.ToLower(strings.Join(strings.Fields(rawCmd), " "))
	if collapsed == "" {
		return false, ""
	}
	if strings.Contains(strings.ReplaceAll(collapsed, " ", ""), ":(){") {
		return true, "shell fork bomb pattern is a kernel redline"
	}
	if isSudoInvocation(collapsed) {
		return true, "privilege escalation via sudo is a kernel redline"
	}
	if isDownloadPipeToShell(collapsed) {
		return true, "piped remote script execution is a kernel redline"
	}
	if isForceGitPush(collapsed) {
		return true, "force git push is a kernel redline"
	}
	for _, rule := range destructiveCommandSubstrings {
		if strings.Contains(collapsed, rule.pattern) {
			return true, rule.reason
		}
	}
	return false, ""
}

func isSudoInvocation(collapsed string) bool {
	fields := strings.FieldsFunc(collapsed, func(r rune) bool {
		return strings.ContainsRune(" \t;&|()\n", r)
	})
	return slices.Contains(fields, "sudo")
}

func isDownloadPipeToShell(collapsed string) bool {
	if !strings.Contains(collapsed, "|") {
		return false
	}
	sawDownloader := false
	for seg := range strings.SplitSeq(collapsed, "|") {
		fields := strings.Fields(seg)
		if len(fields) == 0 {
			continue
		}
		if sawDownloader && invokesShellBinary(fields) {
			return true
		}
		if containsBaseWord(fields, "curl") || containsBaseWord(fields, "wget") {
			sawDownloader = true
		}
	}
	return false
}

func invokesShellBinary(fields []string) bool {
	cmd := filepath.Base(fields[0])
	if isShellBinaryName(cmd) {
		return true
	}
	if (cmd == "env" || cmd == "sudo") && len(fields) > 1 {
		return isShellBinaryName(filepath.Base(fields[1]))
	}
	return false
}

func isShellBinaryName(name string) bool {
	switch name {
	case "sh", "bash", "zsh", "dash", "ash", "ksh":
		return true
	default:
		return false
	}
}

func containsBaseWord(fields []string, target string) bool {
	for _, f := range fields {
		if filepath.Base(f) == target {
			return true
		}
	}
	return false
}

func isForceGitPush(collapsed string) bool {
	if !strings.Contains(collapsed, "git push") {
		return false
	}
	if strings.Contains(collapsed, "--force") {
		return true
	}
	for tok := range strings.FieldsSeq(collapsed) {
		if tok == "-f" {
			return true
		}
	}
	return false
}

func buildAuditStampMessage(payload []byte) []byte {
	msg := make([]byte, 0, len(auditStampDomainPrefix)+len(payload))
	msg = append(msg, auditStampDomainPrefix...)
	msg = append(msg, payload...)
	return msg
}

func canonicalAuditReceiptBytes(r AuditReceipt) ([]byte, error) {
	return json.Marshal(canonicalAuditReceipt{
		ReceiptID:      r.ReceiptID,
		SessionID:      r.SessionID,
		ProjectID:      r.ProjectID,
		ActionKind:     r.ActionKind,
		TargetResource: r.TargetResource,
		RiskLevel:      r.RiskLevel,
		Decision:       r.Decision,
		Reviewer:       r.Reviewer,
		Rationale:      r.Rationale,
		CreatedAt:      r.CreatedAt,
	})
}

func newReceiptID() (string, error) {
	suffix, err := randomHex(12)
	if err != nil {
		return "", fmt.Errorf("generate audit receipt id: %w", err)
	}
	return "rcpt-" + suffix, nil
}

func formatHumanOverrideRationale(receiptID, comment string) string {
	if comment == "" {
		return humanOverrideRationalePrefix + receiptID
	}
	return humanOverrideRationalePrefix + receiptID + ": " + comment
}

func extractOverrideTarget(r AuditReceipt) string {
	if r.Reviewer != "human_override" {
		return ""
	}
	rest, ok := strings.CutPrefix(r.Rationale, humanOverrideRationalePrefix)
	if !ok {
		return ""
	}
	if id, _, found := strings.Cut(rest, ":"); found {
		return strings.TrimSpace(id)
	}
	return strings.TrimSpace(rest)
}

func appendJSONLine0600(path string, line []byte) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("open audit receipts log: %w", err)
	}
	closed := false
	defer func() {
		if !closed {
			_ = f.Close()
		}
	}()
	if err := f.Chmod(0o600); err != nil {
		return fmt.Errorf("chmod audit receipts log: %w", err)
	}
	if _, err := f.Write(line); err != nil {
		return fmt.Errorf("write audit receipt: %w", err)
	}
	if err := f.Sync(); err != nil {
		return fmt.Errorf("sync audit receipts log: %w", err)
	}
	closed = true
	return f.Close()
}
