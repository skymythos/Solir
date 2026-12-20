package adapters

import (
	"encoding/json"
	"testing"
)

func TestPromptImages(t *testing.T) {
	images := []PromptImage{{MIME: "image/jpeg", Data: "/9j/2Q=="}}
	cases := []struct {
		content any
		want    string
	}{
		{buildCodexTurnInput("look", []string{"digest"}, images...), `[{"type":"text","text":"look"},{"type":"image","url":"data:image/jpeg;base64,/9j/2Q=="}]`},
		{claudeContent("look", images), `[{"text":"look","type":"text"},{"source":{"data":"/9j/2Q==","media_type":"image/jpeg","type":"base64"},"type":"image"}]`},
		{acpContent("look", images, true), `[{"type":"text","text":"look"},{"data":"/9j/2Q==","mimeType":"image/jpeg","type":"image"}]`},
		{acpContent("look", images, false), `[{"type":"text","text":"look"}]`},
	}
	for _, tc := range cases {
		got, err := json.Marshal(tc.content)
		if err != nil || string(got) != tc.want {
			t.Fatalf("unexpected image prompt %s: %v", got, err)
		}
	}
}
