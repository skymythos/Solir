package a2ui

import (
	"encoding/json"
	"fmt"
	"testing"
)

func TestParseA2uiNDJSONComponentCap(t *testing.T) {
	comps := make([]map[string]any, 0, maxComponents+1)
	for i := range maxComponents + 1 {
		comps = append(comps, map[string]any{"id": fmt.Sprintf("c-%d", i), "component": "Text", "text": "x"})
	}
	msg := map[string]any{
		"version": "1.0",
		"createSurface": map[string]any{
			"surfaceId":  "s-cap",
			"components": comps,
		},
	}
	raw, err := json.Marshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseSurface(string(raw)); err == nil {
		t.Fatal("expected component cap error")
	}
}
