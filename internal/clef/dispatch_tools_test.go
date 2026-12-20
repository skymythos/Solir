package clef

import (
	"slices"
	"testing"
)

func TestDispatchToolsAllowlist(t *testing.T) {
	want := []string{
		"project_dispatch_thread",
		"project_inspect_thread",
		"project_list_threads",
		"project_stop_thread",
	}
	tools := dispatchTools()
	if len(tools) != len(want) {
		t.Errorf("dispatchTools() returned %d tools, want %d", len(tools), len(want))
	}

	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		names = append(names, tool.Name)
	}
	slices.Sort(names)
	if !slices.Equal(names, want) {
		t.Errorf("dispatchTools() names = %q, want %q", names, want)
	}
}
