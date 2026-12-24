package adapters

import (
	"encoding/base64"
	"encoding/json"
	"mime"
	"net/url"
	"strings"
)

const maxAppBytes = 1536 << 10

type AppResource struct {
	URI  string `json:"uri"`
	MIME string `json:"mimeType"`
	Text string `json:"text"`
	Blob string `json:"blob"`
}
type AppContent struct {
	Type     string       `json:"type"`
	Resource *AppResource `json:"resource"`
	Text     string       `json:"text"`
}
type AppResult struct {
	Content    []AppContent    `json:"content"`
	Structured json.RawMessage `json:"structuredContent"`
	Failed     bool            `json:"isError"`
}
type appPayload struct {
	URI    string          `json:"uri"`
	HTML   string          `json:"html"`
	Result json.RawMessage `json:"result"`
	Input  json.RawMessage `json:"input"`
}

func uiResourceURI(raw string) bool {
	if len(raw) > 4096 || !strings.HasPrefix(raw, "ui://") {
		return false
	}
	u, err := url.Parse(raw)
	return err == nil && u.Host != "" && u.User == nil
}
func embeddedResource(out AppResult, uri string) (AppResource, bool) {
	for _, c := range out.Content {
		r := c.Resource
		if c.Type != "resource" || r == nil || !uiResourceURI(r.URI) {
			continue
		}
		if uri == "" || r.URI == uri {
			return *r, true
		}
	}
	return AppResource{}, false
}
func resourcePage(r AppResource) string {
	media, params, err := mime.ParseMediaType(r.MIME)
	if err != nil || media != "text/html" || params["profile"] != "mcp-app" {
		return ""
	}
	if len(r.Text) > maxAppBytes || len(r.Blob) > maxAppBytes*2 {
		return ""
	}
	if r.Text != "" {
		return r.Text
	}
	data, err := base64.StdEncoding.DecodeString(r.Blob)
	if err != nil || len(data) > maxAppBytes {
		return ""
	}
	return string(data)
}
func appSummary(out AppResult) string {
	var parts []string
	for _, c := range out.Content {
		if c.Type == "text" && c.Text != "" {
			parts = append(parts, c.Text)
		}
	}
	return strings.Join(parts, "\n\n")
}

type MCPAppProvider interface {
	AttachApp(*CanonicalEvent, AppResource, json.RawMessage, AppResult, func(string) string)
}

type EmbeddedApps struct{}

func (EmbeddedApps) AttachApp(ev *CanonicalEvent, r AppResource, input json.RawMessage, out AppResult, scrub func(string) string) {
	if ev.IsError || out.Failed || !uiResourceURI(r.URI) {
		return
	}
	ev.Text = scrub(appSummary(out))
	html := resourcePage(r)
	if html == "" {
		return
	}
	result := appToolContent(out)
	payload := appPayload{URI: scrub(r.URI), HTML: scrub(html), Result: scrubAppValue(result, scrub), Input: scrubAppValue(input, scrub)}
	data, err := json.Marshal(payload)
	if err != nil || len(data) > 2*maxAppBytes {
		return
	}
	ev.ToolKind = "mcp_app"
	ev.ToolAttachment = data
}
func appToolContent(result AppResult) json.RawMessage {
	text := appSummary(result)
	v := struct {
		Content    []map[string]string `json:"content"`
		Structured json.RawMessage     `json:"structuredContent,omitempty"`
	}{Content: []map[string]string{{"type": "text", "text": text}}, Structured: result.Structured}
	data, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return data
}

func (p *parsedTurnRequest) attachEmbeddedApp(ev *CanonicalEvent, input, raw json.RawMessage) {
	if p.apps == nil || ev.IsError || len(raw) == 0 || len(raw) > 2*maxAppBytes {
		return
	}
	var out AppResult
	if raw[0] == '[' {
		if json.Unmarshal(raw, &out.Content) != nil {
			return
		}
	} else if json.Unmarshal(raw, &out) != nil {
		return
	}
	r, ok := embeddedResource(out, "")
	if ok {
		p.apps.AttachApp(ev, r, input, out, p.scrub)
	}
}
