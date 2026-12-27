package auth

import (
	"bufio"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
)

const auditLineLimit = 1024 * 1024

const auditBufferBytes = 64 * 1024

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
	scanner.Buffer(make([]byte, 0, auditBufferBytes), auditLineLimit)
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
