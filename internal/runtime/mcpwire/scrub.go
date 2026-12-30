package mcpwire

import (
	"bytes"
	"encoding/json"
	"strings"
)

const (
	maxScrubDepth       = 24
	maxScrubResultBytes = 512 << 10
	MaxToolInputBytes   = 8 << 10
	OmittedToolInput    = "[input truncated]"
)

type AppPayload struct {
	URI    string          `json:"uri"`
	HTML   string          `json:"html"`
	Result json.RawMessage `json:"result"`
	Input  json.RawMessage `json:"input"`
}

func BuildAppAttachment(r Resource, input json.RawMessage, out Result, scrub func(string) string) (string, []byte, bool) {
	if out.Failed || !ValidUIResourceURI(r.URI) {
		return "", nil, false
	}
	summary := scrub(Summary(out))
	html := Page(r)
	if html == "" {
		return summary, nil, false
	}
	result := ToolContent(out)
	payload := AppPayload{
		URI:    scrub(r.URI),
		HTML:   scrub(html),
		Result: ScrubAppValue(result, scrub),
		Input:  ScrubAppValue(input, scrub),
	}
	data, err := json.Marshal(payload)
	if err != nil || len(data) > MaxEnvelopeBytes {
		return summary, nil, false
	}
	return summary, data, true
}

func DecodeResult(raw json.RawMessage) (Result, bool) {
	if len(raw) == 0 || len(raw) > MaxEnvelopeBytes {
		return Result{}, false
	}
	var out Result
	if raw[0] == '[' {
		return out, json.Unmarshal(raw, &out.Content) == nil
	}
	return out, json.Unmarshal(raw, &out) == nil
}

func IsPrivateResultKey(key string) bool {
	normalized := strings.NewReplacer("_", "", "-", "", " ", "").Replace(strings.ToLower(key))
	switch normalized {
	case "authorization", "cookie", "setcookie", "apikey", "token", "idtoken", "accesstoken", "refreshtoken", "password", "passphrase", "secret", "clientsecret", "privatekey", "credential", "credentials", "signature", "xamzsignature":
		return true
	}
	return false
}

func cleanToolValue(value any, scrub func(string) string, depth int) any {
	if depth > maxScrubDepth {
		return "[truncated]"
	}
	switch v := value.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		for key, field := range v {
			if key == "_meta" || IsPrivateResultKey(key) {
				continue
			}
			out[scrub(key)] = cleanToolValue(field, scrub, depth+1)
		}
		return out
	case []any:
		for i, field := range v {
			v[i] = cleanToolValue(field, scrub, depth+1)
		}
		return v
	case string:
		return scrub(v)
	default:
		return v
	}
}

func ScrubAppValue(value json.RawMessage, scrub func(string) string) json.RawMessage {
	if len(value) == 0 || len(value) > maxScrubResultBytes {
		return nil
	}
	var v any
	decoder := json.NewDecoder(bytes.NewReader(value))
	decoder.UseNumber()
	if decoder.Decode(&v) != nil {
		return nil
	}
	clean, err := json.Marshal(cleanToolValue(v, scrub, 0))
	if err != nil {
		return nil
	}
	return clean
}

func FormatToolInput(raw json.RawMessage, scrub func(string) string) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	if len(raw) > MaxToolInputBytes {
		return "args: " + OmittedToolInput
	}
	data := ScrubAppValue(raw, scrub)
	if len(data) == 0 || len(data) > MaxToolInputBytes {
		return "args: " + OmittedToolInput
	}
	return "args: " + string(data)
}

func FormatToolResult(raw json.RawMessage, scrub func(string) string) (string, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return "", false
	}
	var result Result
	if json.Unmarshal(raw, &result) != nil || (result.Content == nil && len(result.Structured) == 0) {
		return string(ScrubAppValue(raw, scrub)), result.Failed
	}
	text := scrub(Summary(result))
	data := ScrubAppValue(result.Structured, scrub)
	if len(data) == 0 || string(data) == "null" {
		return text, result.Failed
	}
	if text == "" || text == string(data) {
		return string(data), result.Failed
	}
	return text + "\n\n" + string(data), result.Failed
}
