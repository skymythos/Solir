package adapters

import (
	"context"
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

type appRead func(*codexItemPayload, string) (mcpwire.Resource, error)

func appReader(ctx context.Context, worker *codexWorker, thread string) appRead {
	return func(item *codexItemPayload, uri string) (mcpwire.Resource, error) {
		request := mcpwire.ReadRequest{Thread: thread, Origin: item.ID, Server: item.Server, URI: uri, Environment: item.Environment, Connector: item.AppContext.Connector}
		readCtx, cancel := codexAttachmentBudget.bind(ctx)
		defer cancel()
		raw, err := worker.call(readCtx, codexMcpServerResourceRead, request)
		if err != nil {
			return mcpwire.Resource{}, err
		}
		return mcpwire.ReadReply(raw, item.ID, uri)
	}
}
func loadAppResource(item *codexItemPayload, out mcpwire.Result, read appRead) (mcpwire.Resource, bool) {
	uri := firstNonEmpty(item.AppUI.URI, item.AppContext.URI, item.ResourceURI)
	if embedded, ok := mcpwire.EmbeddedResource(out, uri); ok {
		return embedded, true
	}
	if read == nil || item.ID == "" || item.Server == "" || !mcpwire.ValidUIResourceURI(uri) {
		return mcpwire.Resource{}, false
	}
	r, err := read(item, uri)
	return r, err == nil && r.URI == uri
}
func attachApp(ev *CanonicalEvent, item *codexItemPayload, parsed *parsedTurnRequest) {
	if ev.IsError || len(item.Result) > mcpwire.MaxEnvelopeBytes {
		return
	}
	var out mcpwire.Result
	if json.Unmarshal(item.Result, &out) != nil || out.Failed {
		return
	}
	r, ok := loadAppResource(item, out, parsed.readApp)
	if !ok {
		return
	}
	parsed.apps.AttachApp(ev, r, item.Arguments, out, parsed.scrub)
}
