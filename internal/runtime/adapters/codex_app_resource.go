package adapters

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"mime"
	"net/url"
	"strings"
	"time"
)

const maxAppBytes = 1536 << 10

type appResource struct {
	URI  string `json:"uri"`
	MIME string `json:"mimeType"`
	Text string `json:"text"`
	Blob string `json:"blob"`
}
type appRequest struct {
	Thread      string `json:"threadId"`
	Server      string `json:"server"`
	URI         string `json:"uri"`
	Environment string `json:"environmentId,omitempty"`
	Origin      string `json:"originCallId"`
	Connector   string `json:"connectorId,omitempty"`
}
type appRead func(*codexItemPayload, string) (appResource, error)
type appMetadata struct {
	URI       string `json:"resourceUri"`
	Connector string `json:"connectorId"`
}
type appContent struct {
	Type     string       `json:"type"`
	Resource *appResource `json:"resource"`
	Text     string       `json:"text"`
}
type appResult struct {
	Content    []appContent    `json:"content"`
	Structured json.RawMessage `json:"structuredContent"`
	Failed     bool            `json:"isError"`
}
type appPayload struct {
	URI    string          `json:"uri"`
	HTML   string          `json:"html"`
	Result json.RawMessage `json:"result"`
	Input  json.RawMessage `json:"input"`
}

func appReader(ctx context.Context, worker *codexWorker, thread string) appRead {
	return func(item *codexItemPayload, uri string) (appResource, error) {
		request := appRequest{Thread: thread, Origin: item.ID, Server: item.Server, URI: uri, Environment: item.Environment, Connector: item.AppContext.Connector}
		readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		raw, err := worker.call(readCtx, "mcpServer/resource/read", request)
		if err != nil {
			return appResource{}, err
		}
		var reply struct {
			Origin   string        `json:"originCallId"`
			Contents []appResource `json:"contents"`
		}
		if len(raw) > 2*maxAppBytes || json.Unmarshal(raw, &reply) != nil || reply.Origin != "" && reply.Origin != item.ID {
			return appResource{}, errors.New("app result unavailable")
		}
		for _, resource := range reply.Contents {
			if resource.URI == uri {
				return resource, nil
			}
		}
		return appResource{}, errors.New("app resource changed")
	}
}
func uiResourceURI(raw string) bool {
	if len(raw) > 4096 || !strings.HasPrefix(raw, "ui://") {
		return false
	}
	u, err := url.Parse(raw)
	return err == nil && u.Host != "" && u.User == nil
}
func embeddedResource(out appResult, uri string) (appResource, bool) {
	for _, c := range out.Content {
		r := c.Resource
		if c.Type != "resource" || r == nil || !uiResourceURI(r.URI) {
			continue
		}
		if uri == "" || r.URI == uri {
			return *r, true
		}
	}
	return appResource{}, false
}
func loadAppResource(item *codexItemPayload, out appResult, read appRead) (appResource, bool) {
	uri := firstNonEmpty(item.AppUI.URI, item.AppContext.URI, item.ResourceURI)
	if embedded, ok := embeddedResource(out, uri); ok {
		return embedded, true
	}
	if read == nil || item.ID == "" || item.Server == "" || !uiResourceURI(uri) {
		return appResource{}, false
	}
	r, err := read(item, uri)
	return r, err == nil && r.URI == uri
}
func resourcePage(r appResource) string {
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
func appSummary(out appResult) string {
	var parts []string
	for _, c := range out.Content {
		if c.Type == "text" && c.Text != "" {
			parts = append(parts, c.Text)
		}
	}
	return strings.Join(parts, "\n\n")
}
func attachApp(ev *CanonicalEvent, item *codexItemPayload, parsed *parsedTurnRequest) {
	if ev.IsError || len(item.Result) > 2*maxAppBytes {
		return
	}
	var out appResult
	if json.Unmarshal(item.Result, &out) != nil || out.Failed {
		return
	}
	r, ok := loadAppResource(item, out, parsed.readApp)
	if !ok {
		return
	}
	ev.Text = parsed.scrub(appSummary(out))
	html := resourcePage(r)
	if html == "" {
		return
	}
	result := appToolContent(out)
	payload := appPayload{URI: parsed.scrub(r.URI), HTML: parsed.scrub(html), Result: scrubAppValue(result, parsed.scrub), Input: scrubAppValue(item.Arguments, parsed.scrub)}
	data, err := json.Marshal(payload)
	if err != nil || len(data) > 2*maxAppBytes {
		return
	}
	ev.ToolKind = "mcp_app"
	ev.ToolAttachment = data
}
func appToolContent(result appResult) json.RawMessage {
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
