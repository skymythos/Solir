package tools

import (
	"context"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestResolveGitHubCLITokenRequiresValidDiscoveryGrant(t *testing.T) {
	tok, ok := ResolveGitHubCLIToken(context.Background(), "github.com", sandbox.DiscoveryGrant{})
	if ok || tok != "" {
		t.Fatalf("expected fail-closed empty token without DiscoveryGrant, got ok=%v tok=%q", ok, tok)
	}
}

func TestNormalizeGitHubCLIHost(t *testing.T) {
	if got := normalizeGitHubCLIHost(""); got != "github.com" {
		t.Fatalf("expected default github.com, got %q", got)
	}
	if got := normalizeGitHubCLIHost("ghe.example.com"); got != "ghe.example.com" {
		t.Fatalf("expected ghe.example.com, got %q", got)
	}
	if got := normalizeGitHubCLIHost("bad host/path"); got != "" {
		t.Fatalf("expected empty for invalid host, got %q", got)
	}
}
