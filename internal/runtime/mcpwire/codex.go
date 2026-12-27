package mcpwire

import (
	"encoding/json"
	"fmt"
	"strings"
)

func AppendCodexFlags(servers []Server, cliArgs *[]string) {
	for _, srv := range servers {
		safeName := strings.ReplaceAll(srv.Name, "-", "_")
		cmdLit, _ := json.Marshal(srv.Command)
		*cliArgs = append(*cliArgs, "-c", fmt.Sprintf("mcp_servers.%s.command=%s", safeName, string(cmdLit)))
		if len(srv.Args) > 0 {
			argsLit, _ := json.Marshal(srv.Args)
			*cliArgs = append(*cliArgs, "-c", fmt.Sprintf("mcp_servers.%s.args=%s", safeName, string(argsLit)))
		}
		if len(srv.EnvVars) > 0 {
			envLit, _ := json.Marshal(srv.EnvVars)
			*cliArgs = append(*cliArgs, "-c", fmt.Sprintf("mcp_servers.%s.env_vars=%s", safeName, string(envLit)))
		}
	}
}

func codexEnvVars(serverName string, cfg map[string]any) []string {
	if explicit, ok := cfg["envVars"].([]string); ok && len(explicit) > 0 {
		return append([]string(nil), explicit...)
	}
	switch strings.ToLower(strings.TrimSpace(serverName)) {
	case "solir-coordinator", "solir_coordinator":
		return []string{"SOLIR_COORDINATOR_TOKEN"}
	case "cua-driver", "cua_driver":
		return []string{"CUA_DRIVER_EMBEDDED", "CUA_DRIVER_HOST_BUNDLE_ID"}
	default:
		return nil
	}
}
