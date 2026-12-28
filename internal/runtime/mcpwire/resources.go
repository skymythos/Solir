package mcpwire

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"mime"
	"net/url"
	"strings"
)

const maxResourceURIBytes = 4096

const maxAppBytes = 1536 << 10
const MaxEnvelopeBytes = 2 * maxAppBytes

type Resource struct {
	URI  string `json:"uri"`
	MIME string `json:"mimeType"`
	Text string `json:"text"`
	Blob string `json:"blob"`
}
type Content struct {
	Type     string    `json:"type"`
	Resource *Resource `json:"resource"`
	Text     string    `json:"text"`
}
type Result struct {
	Content    []Content       `json:"content"`
	Structured json.RawMessage `json:"structuredContent"`
	Failed     bool            `json:"isError"`
}

func ValidUIResourceURI(raw string) bool {
	if len(raw) > maxResourceURIBytes || !strings.HasPrefix(raw, "ui://") {
		return false
	}
	u, err := url.Parse(raw)
	return err == nil && u != nil && u.Host != "" && u.User == nil
}
func EmbeddedResource(out Result, uri string) (Resource, bool) {
	for _, c := range out.Content {
		r := c.Resource
		if c.Type != "resource" || r == nil || !ValidUIResourceURI(r.URI) {
			continue
		}
		if uri == "" || r.URI == uri {
			return *r, true
		}
	}
	return Resource{}, false
}
func Page(r Resource) string {
	media, params, err := mime.ParseMediaType(r.MIME)
	if err != nil || media != "text/html" || params["profile"] != "mcp-app" {
		return ""
	}
	if len(r.Text) > maxAppBytes || len(r.Blob) > MaxEnvelopeBytes {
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
func Summary(out Result) string {
	var parts []string
	for _, c := range out.Content {
		if c.Type == "text" && c.Text != "" {
			parts = append(parts, c.Text)
		}
	}
	return strings.Join(parts, "\n\n")
}

func ToolContent(result Result) json.RawMessage {
	text := Summary(result)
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

type ReadRequest struct {
	Thread      string `json:"threadId"`
	Server      string `json:"server"`
	URI         string `json:"uri"`
	Environment string `json:"environmentId,omitempty"`
	Origin      string `json:"originCallId"`
	Connector   string `json:"connectorId,omitempty"`
}
type Metadata struct {
	URI       string `json:"resourceUri"`
	Connector string `json:"connectorId"`
}

func ReadReply(raw []byte, origin, uri string) (Resource, error) {
	var reply struct {
		Origin   string     `json:"originCallId"`
		Contents []Resource `json:"contents"`
	}
	if len(raw) > MaxEnvelopeBytes || json.Unmarshal(raw, &reply) != nil || reply.Origin != "" && reply.Origin != origin {
		return Resource{}, errors.New("app result unavailable")
	}
	for _, resource := range reply.Contents {
		if resource.URI == uri {
			return resource, nil
		}
	}
	return Resource{}, errors.New("app resource changed")
}
