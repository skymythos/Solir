//go:build ignore

package main

import "github.com/SkyMythos-ai/skybot/scripts/internal/goguard"

func main() {
	policy := goguard.Policy{
		OSExecAllowedDirs: map[string]bool{
			"internal/sandbox":  true,
			"internal/tools":    true,
			"internal/projects": true,
		},

		CriticalErrPackages: map[string]bool{
			"internal/auth":       true,
			"internal/bus":        true,
			"internal/clef":       true,
			"internal/connector":  true,
			"internal/sandbox":    true,
			"internal/supervisor": true,
			"internal/tools":      true,
			"internal/daemon":     true,
			"internal/maas":       true,
			"internal/localenv":   true,
		},

		UnproxiedHTTPGuardedDirs: map[string]bool{
			"internal/httpbody":   true,
			"internal/auth":       true,
			"internal/bus":        true,
			"internal/clef":       true,
			"internal/connector":  true,
			"internal/daemon":     true,
			"internal/isolation":  true,
			"internal/localenv":   true,
			"internal/maas":       true,
			"internal/sessionlog": true,
			"internal/tools":      true,
		},
	}
	policy.Main()
}
