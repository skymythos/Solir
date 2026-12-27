package mcpwire

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestParseAndCloneIsolateMutableInputs(t *testing.T) {
	args := []string{"--stdio"}
	forwarded := []string{"TOKEN"}
	private := map[string]string{"KEY": "original"}
	servers := Parse(map[string]any{
		"b":       map[string]any{"command": " runner ", "args": args, "envVars": forwarded, "env": private},
		"a":       map[string]any{"command": "bridge", "args": []any{4, "fast"}, "env": map[string]any{"region": "east", "ignored": false}},
		"invalid": map[string]any{"command": " "},
		" ":       map[string]any{"command": "invalid"},
	})
	if len(servers) != 2 || servers[0].Name != "a" || servers[1].Command != "runner" || !slices.Equal(servers[0].Args, []string{"fast"}) || len(servers[0].Env) != 1 {
		t.Fatalf("unexpected servers %#v", servers)
	}
	args[0] = "changed"
	forwarded[0] = "changed"
	private["KEY"] = "changed"
	copyServers := Clone(servers)
	servers[1].Args[0] = "changed"
	servers[1].EnvVars[0] = "changed"
	servers[1].Env["KEY"] = "changed"
	if got := copyServers[1]; got.Args[0] != "--stdio" || got.EnvVars[0] != "TOKEN" || got.Env["KEY"] != "original" {
		t.Fatalf("shared mutable config %#v", got)
	}
	if Clone(nil) != nil || Parse(nil) != nil || Clone([]Server{{Env: map[string]string{}}})[0].Env != nil {
		t.Fatal("empty config must remain absent")
	}
}

func TestWorkerEnvironmentIsScopedAndDeterministic(t *testing.T) {
	specs := Parse(map[string]any{"solir-coordinator": map[string]any{"command": "bridge", "env": map[string]string{"MODE": "private"}}})
	const token = "SOLIR_COORDINATOR_TOKEN"
	first := ForACP(specs, map[string]string{token: "once", "UNRELATED": "secret", "MODE": "global"})
	next := ForACP(specs, map[string]string{token: ""})
	want := []EnvVar{{Name: "MODE", Value: "private"}, {Name: token, Value: "once"}}
	if !reflect.DeepEqual(first[0].Env, want) || !reflect.DeepEqual(next[0].Env, want[:1]) || next[0].Args == nil {
		t.Fatalf("overlay leaked %#v %#v", first, next)
	}
	var args []string
	AppendCodexFlags(specs, &args)
	if got := strings.Join(args, " "); got != `-c mcp_servers.solir_coordinator.command="bridge" -c mcp_servers.solir_coordinator.env_vars=["SOLIR_COORDINATOR_TOKEN"]` {
		t.Fatalf("unexpected flags %s", got)
	}
}
