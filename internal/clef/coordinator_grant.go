package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type parsedToolRelayGrantInput struct {
	targetURL         string
	host              string
	secretKeyRef      string
	headerName        string
	secretValuePrefix string
	allowedMethods    []string
	ttl               time.Duration
}

func parseToolRelayGrantInput(rawInput json.RawMessage) (parsedToolRelayGrantInput, error) {
	var in struct {
		TargetURL         string   `json:"target_url"`
		SecretKeyRef      string   `json:"secret_key_ref"`
		HeaderName        string   `json:"header_name"`
		SecretValuePrefix string   `json:"secret_value_prefix"`
		AllowedMethods    []string `json:"allowed_methods"`
		TTLSeconds        int      `json:"ttl_seconds"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return parsedToolRelayGrantInput{}, fmt.Errorf("invalid tool relay grant input: %w", err)
	}
	targetURL := strings.TrimSpace(in.TargetURL)
	if err := sandbox.ValidatePublicURL(targetURL); err != nil {
		return parsedToolRelayGrantInput{}, err
	}
	parsedURL, err := url.Parse(targetURL)
	if err != nil {
		return parsedToolRelayGrantInput{}, err
	}
	secretRef := strings.TrimSpace(in.SecretKeyRef)
	if secretRef == "" {
		return parsedToolRelayGrantInput{}, errors.New("secret_key_ref is required")
	}
	headerName := strings.TrimSpace(in.HeaderName)
	if headerName == "" {
		headerName = "Authorization"
	}
	ttl := min(time.Duration(in.TTLSeconds)*time.Second, time.Hour)
	return parsedToolRelayGrantInput{
		targetURL:         targetURL,
		host:              parsedURL.Hostname(),
		secretKeyRef:      secretRef,
		headerName:        headerName,
		secretValuePrefix: in.SecretValuePrefix,
		allowedMethods:    in.AllowedMethods,
		ttl:               ttl,
	}, nil
}

func (g *Gateway) authorizeToolRelayHost(ctx context.Context, projectID, sessionID, host, secretRef string) error {
	policyProjectID := projectID
	if policyProjectID == workspaceScopeProjectID {
		policyProjectID = ""
	}
	if g.cfg.Policy != nil && g.cfg.Policy.IsDomainAllowed(host, policyProjectID) {
		return nil
	}
	receipt, decision := g.evaluateGuardianDecision(auth.GuardianActionInput{
		SessionID:      sessionID,
		ProjectID:      policyProjectID,
		ActionKind:     "network_elevation",
		TargetResource: host,
		Transport:      peerTransportName(g.anyActivePeer()),
	})
	if decision == auth.GuardianDeny {
		return fmt.Errorf("tool relay network elevation denied by guardian: %s", receipt.Rationale)
	}
	if decision == auth.GuardianAllowLowRisk {
		return nil
	}
	reply, _, err := g.RequestApproval(ctx, nil, &clefpb.ApprovalRequest{
		ApprovalId:              fmt.Sprintf("ap-relay-%d", time.Now().UTC().UnixNano()),
		SessionId:               sessionID,
		ProjectId:               policyProjectID,
		Kind:                    clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS,
		RiskLevel:               clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		TargetResource:          host,
		ImpactScope:             fmt.Sprintf("ToolRelay secret-injected access to %s via %s", host, secretRef),
		AllowRememberForProject: true,
	})
	if err != nil {
		return fmt.Errorf("tool relay network elevation rejected: %w", err)
	}
	scope := reply.GetGrantScope()
	if scope != clefpb.GrantScope_GRANT_SCOPE_ONCE && scope != clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		return errors.New("tool relay network elevation denied")
	}
	if scope == clefpb.GrantScope_GRANT_SCOPE_PROJECT && g.cfg.Policy != nil {
		if _, allowErr := g.cfg.Policy.AllowDomain(sandbox.DomainRule{
			Host:      host,
			Scope:     sandbox.ScopeProject,
			ProjectID: policyProjectID,
		}); allowErr != nil {
			slog.Debug("persist tool relay approved domain failed", "host", host, "err", allowErr)
		}
	}
	return nil
}

func (g *Gateway) coordToolRelayRequestGrant(
	ctx context.Context,
	projectID, sessionID string,
	rawInput json.RawMessage,
) (mcp.ToolResult, error) {
	if g.relay == nil {
		return mcp.ToolResult{}, errors.New("tool relay unavailable")
	}
	parsed, err := parseToolRelayGrantInput(rawInput)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	val, exists := g.secrets.Get(parsed.secretKeyRef)
	if !exists || val == "" {
		return mcp.ToolResult{}, fmt.Errorf("secret reference %q not found", parsed.secretKeyRef)
	}
	if err := g.authorizeToolRelayHost(ctx, projectID, sessionID, parsed.host, parsed.secretKeyRef); err != nil {
		return mcp.ToolResult{}, err
	}
	lease, err := g.relay.IssueGrant(sandbox.RelayGrantSpec{
		SessionID:         sessionID,
		TargetBaseURL:     parsed.targetURL,
		AllowedMethods:    parsed.allowedMethods,
		SecretHeaderName:  parsed.headerName,
		SecretValuePrefix: parsed.secretValuePrefix,
		SecretKeyRef:      parsed.secretKeyRef,
		TTL:               parsed.ttl,
	})
	if err != nil {
		return mcp.ToolResult{}, err
	}
	g.refreshScrubberSecrets()
	return jsonCoordinatorResult(map[string]any{
		"relay_url":    lease.RelayURL,
		"grant_id":     lease.GrantID,
		"lease_header": lease.LeaseHeader,
		"lease_token":  lease.LeaseSecret,
		"header_name":  parsed.headerName,
		"expires_at":   lease.ExpiresAt.UTC().Format(time.RFC3339),
	})
}
