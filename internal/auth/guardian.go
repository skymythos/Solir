package auth

import (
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

const initialReceiptCapacity = 64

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

type RuntimeDecision interface {
	Allows(kind, target string) bool
}

type GuardianActionInput struct {
	Runtime        RuntimeDecision `json:"-"`
	SessionID      string          `json:"sessionId"`
	ProjectID      string          `json:"projectId"`
	ActionKind     string          `json:"actionKind"`
	TargetResource string          `json:"targetResource"`
	Command        string          `json:"command"`
	Transport      string          `json:"transport"`
	ProtectedPath  bool            `json:"protectedPath"`
	Destructive    bool            `json:"destructive"`
}

type Guardian struct {
	runtimes         []string
	mu               sync.RWMutex
	trust            *TrustAuthority
	receiptsPath     string
	policyPath       string
	policy           GuardianPolicy
	agents           AgentPreferences
	securityRevision uint32
	conversations    map[string]ConversationAccess
	receipts         []AuditReceipt
	receiptsByID     map[string]AuditReceipt
	overriddenIDs    map[string]bool
}

func OpenGuardian(solirHome string, trust *TrustAuthority, runtimes []string) (*Guardian, error) {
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
		runtimes:      slices.Clone(runtimes),
		trust:         trust,
		receiptsPath:  filepath.Join(metaDir, "audit_receipts.jsonl"),
		policyPath:    filepath.Join(metaDir, "guardian_policy.json"),
		receipts:      make([]AuditReceipt, 0, initialReceiptCapacity),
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

	settings := g.legacyPreferences(p)
	settings.Revision = g.agents.Revision
	for key, value := range g.agents.Modes {
		if strings.Contains(key, ":") {
			settings.Modes[key] = value
		}
	}
	return g.replaceSecurityPolicyLocked(p, settings)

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
	g.securityRevision = g.agents.Revision
	if g.agents.Revision == 0 {
		g.agents = g.legacyPreferences(g.policy)
	}
	return nil
}
