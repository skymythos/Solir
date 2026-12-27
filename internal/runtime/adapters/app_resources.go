package adapters

import (
	"encoding/json"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

type appPayload struct {
	URI    string          `json:"uri"`
	HTML   string          `json:"html"`
	Result json.RawMessage `json:"result"`
	Input  json.RawMessage `json:"input"`
}

type MCPAppProvider interface {
	AttachApp(*CanonicalEvent, mcpwire.Resource, json.RawMessage, mcpwire.Result, func(string) string)
}

type EmbeddedApps struct{}

func (EmbeddedApps) AttachApp(ev *CanonicalEvent, r mcpwire.Resource, input json.RawMessage, out mcpwire.Result, scrub func(string) string) {
	if ev.IsError || out.Failed || !mcpwire.ValidUIResourceURI(r.URI) {
		return
	}
	ev.Text = scrub(mcpwire.Summary(out))
	html := mcpwire.Page(r)
	if html == "" {
		return
	}
	result := mcpwire.ToolContent(out)
	payload := appPayload{URI: scrub(r.URI), HTML: scrub(html), Result: scrubAppValue(result, scrub), Input: scrubAppValue(input, scrub)}
	data, err := json.Marshal(payload)
	if err != nil || len(data) > mcpwire.MaxEnvelopeBytes {
		return
	}
	ev.ToolKind = "mcp_app"
	ev.ToolAttachment = data
}
func (p *parsedTurnRequest) attachEmbeddedApp(ev *CanonicalEvent, input, raw json.RawMessage) {
	if p.apps == nil || ev.IsError || len(raw) == 0 || len(raw) > mcpwire.MaxEnvelopeBytes {
		return
	}
	var out mcpwire.Result
	if raw[0] == '[' {
		if json.Unmarshal(raw, &out.Content) != nil {
			return
		}
	} else if json.Unmarshal(raw, &out) != nil {
		return
	}
	r, ok := mcpwire.EmbeddedResource(out, "")
	if ok {
		p.apps.AttachApp(ev, r, input, out, p.scrub)
	}
}
