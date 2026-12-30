package adapters

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

func TestCodexAppResource(t *testing.T) {
	var event CanonicalEvent
	requested := 0
	parsed := &parsedTurnRequest{apps: EmbeddedApps{}, sink: func(e CanonicalEvent) { event = e }, scrub: func(text string) string { return strings.ReplaceAll(text, "hidden-key", "[scrubbed]") }}
	parsed.readApp = func(item *codexItemPayload, uri string) (mcpwire.Resource, error) {
		requested++
		if item.ID != "call" || item.Server != "host" || uri != "ui://host/card" {
			t.Fatal("wrong resource scope")
		}
		return mcpwire.Resource{URI: uri, Text: "<form>hello</form>", MIME: "text/html;profile=mcp-app"}, nil
	}
	data := json.RawMessage(`{"threadId":"local","item":{"id":"call","type":"mcpToolCall","server":"host","tool":"budget","arguments":{"title":"hidden-key"},"mcpAppUi":{"resourceUri":"ui://host/card"},"result":{"_meta":{"credential":"other-secret"},"content":[{"type":"text","text":"April"}],"structuredContent":{"key":"hidden-key"}}}}`)
	handleCodexItemEvent("item/completed", data, parsed, &codexTurnState{})
	if requested != 1 || event.ToolKind != "mcp_app" || event.Text != "April" {
		t.Fatalf("wrong app event %#v", event)
	}
	if bytes.Contains(event.ToolAttachment, []byte("hidden-key")) || bytes.Contains(event.ToolAttachment, []byte("other-secret")) {
		t.Fatal("raw metadata forwarded")
	}
	var payload mcpwire.AppPayload
	if json.Unmarshal(event.ToolAttachment, &payload) != nil || payload.HTML != "<form>hello</form>" {
		t.Fatal("invalid app data")
	}
	handleCodexItemEvent("item/completed", bytes.ReplaceAll(data, []byte("ui://host/card"), []byte("https://host/card")), parsed, &codexTurnState{})
	if requested != 1 || event.ToolKind != "mcp" || event.ToolAttachment != nil {
		t.Fatal("unexpected external resource read")
	}
	handleCodexItemEvent("item/completed", json.RawMessage(`{"item":{"id":"two","type":"mcpToolCall","result":{"content":[{"type":"resource","resource":{"uri":"ui://app/list","mimeType":"text/html;profile=mcp-app","text":"<div>list</div>"}}]}}}`), parsed, &codexTurnState{})
	if requested != 1 || event.ToolKind != "mcp_app" {
		t.Fatal("inline content was not used")
	}
}
