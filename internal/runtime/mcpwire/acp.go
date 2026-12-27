package mcpwire

import (
	"maps"
	"slices"
	"strings"
)

type EnvVar struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type ACPServer struct {
	Name    string   `json:"name"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
	Env     []EnvVar `json:"env"`
}

func ForACP(specs []Server, envOverlay map[string]string) []ACPServer {
	out := make([]ACPServer, 0, len(specs))
	for _, srv := range specs {
		if strings.TrimSpace(srv.Name) == "" || strings.TrimSpace(srv.Command) == "" {
			continue
		}
		args := make([]string, len(srv.Args))
		copy(args, srv.Args)
		envList := acpEnvironment(srv, envOverlay)
		out = append(out, ACPServer{
			Name:    srv.Name,
			Command: srv.Command,
			Args:    args,
			Env:     envList,
		})
	}
	return out
}

func acpEnvironment(srv Server, envOverlay map[string]string) []EnvVar {
	merged := make(map[string]string, len(srv.Env)+len(srv.EnvVars))
	for _, key := range srv.EnvVars {
		if val, ok := envOverlay[key]; ok && val != "" {
			merged[key] = val
		}
	}
	maps.Copy(merged, srv.Env)
	if len(merged) == 0 {
		return []EnvVar{}
	}
	keys := make([]string, 0, len(merged))
	for k := range merged {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	out := make([]EnvVar, 0, len(keys))
	for _, k := range keys {
		out = append(out, EnvVar{Name: k, Value: merged[k]})
	}
	return out
}
