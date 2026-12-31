package mcpwire

import (
	"maps"
	"slices"
	"sort"
	"strings"
)

type Server struct {
	Name    string
	Command string
	Args    []string
	Env     map[string]string
	EnvVars []string
}

func Parse(raw map[string]any) []Server {
	if len(raw) == 0 {
		return nil
	}
	names := make([]string, 0, len(raw))
	for name := range raw {
		names = append(names, name)
	}
	sort.Strings(names)

	out := make([]Server, 0, len(names))
	for _, name := range names {
		spec, ok := parseServer(name, raw[name])
		if !ok {
			continue
		}
		out = append(out, spec)
	}
	return out
}

func parseServer(name string, rawCfg any) (Server, bool) {
	cleanName := strings.TrimSpace(name)
	cfg, ok := rawCfg.(map[string]any)
	if cleanName == "" || !ok {
		return Server{}, false
	}
	cmd, _ := cfg["command"].(string)
	cleanCmd := strings.TrimSpace(cmd)
	if cleanCmd == "" {
		return Server{}, false
	}
	return Server{
		Name:    cleanName,
		Command: cleanCmd,
		Args:    extractStringSlice(cfg["args"]),
		Env:     extractStringMap(cfg["env"]),
		EnvVars: codexEnvVars(cleanName, cfg),
	}, true
}

func extractStringSlice(raw any) []string {
	switch typed := raw.(type) {
	case []string:
		if len(typed) == 0 {
			return nil
		}
		return append([]string(nil), typed...)
	case []any:
		out := make([]string, 0, len(typed))
		for _, item := range typed {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}

func extractStringMap(raw any) map[string]string {
	switch typed := raw.(type) {
	case map[string]string:
		if len(typed) == 0 {
			return nil
		}
		return maps.Clone(typed)
	case map[string]any:
		out := make(map[string]string, len(typed))
		for k, v := range typed {
			if s, ok := v.(string); ok {
				out[k] = s
			}
		}
		if len(out) == 0 {
			return nil
		}
		return out
	default:
		return nil
	}
}

func Clone(src []Server) []Server {
	if len(src) == 0 {
		return nil
	}
	out := make([]Server, len(src))
	for i, srv := range src {
		out[i] = Server{
			Name:    srv.Name,
			Command: srv.Command,
			Args:    append([]string(nil), srv.Args...),
			Env:     extractStringMap(srv.Env),
			EnvVars: append([]string(nil), srv.EnvVars...),
		}
	}
	return out
}

func CoordinatorProject(servers []Server, binary, socket, session string) string {
	var project string
	for _, server := range servers {
		if server.Name == "solir_coordinator" {
			return ""
		}
		if server.Name != "solir-coordinator" {
			continue
		}
		if project != "" || server.Command != binary || len(server.Args) != 7 || server.Args[4] == "" {
			return ""
		}
		project = server.Args[4]
		if !slices.Equal(server.Args, []string{"coordinator-mcp", "--socket", socket, "--project-id", project, "--session-id", session}) {
			return ""
		}
	}
	return project
}
