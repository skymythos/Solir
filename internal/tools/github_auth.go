package tools

import (
	"context"
	"os/exec"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func ResolveGitHubCLIToken(ctx context.Context, host string, grant sandbox.DiscoveryGrant) (string, bool) {
	if !grant.AllowsAuthCheck() || !grant.AllowsPathScan() {
		return "", false
	}
	cleanHost := normalizeGitHubCLIHost(host)
	if cleanHost == "" {
		return "", false
	}
	ghBin, err := exec.LookPath("gh")
	if err != nil || strings.TrimSpace(ghBin) == "" {
		return "", false
	}
	if ctx == nil {
		ctx = context.Background()
	}
	runCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(runCtx, ghBin, "auth", "token", "--hostname", cleanHost).Output()
	if err != nil {
		return "", false
	}
	tok := strings.TrimSpace(string(out))
	if tok == "" {
		return "", false
	}
	return tok, true
}

func normalizeGitHubCLIHost(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return "github.com"
	}
	if strings.ContainsAny(trimmed, " \t\r\n/\\:@") {
		return ""
	}
	return trimmed
}
