package adapters

import (
	"bytes"
	"encoding/json"
	"net/url"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

const (
	maxSourceURLBytes    = 4096
	maxSearchQueries     = 12
	maxSourceCandidates  = 100
	maxSearchSources     = 24
	maxSourceRowBytes    = 128 << 10
	maxSearchDepth       = 24
	maxSearchResultBytes = 512 << 10
)

const codexActionSearch = "search"

const (
	maxToolInput     = 8 << 10
	maxWebReport     = 36 << 10
	omittedToolInput = "[input truncated]"
)

type webAction struct {
	Type    string   `json:"type"`
	URL     string   `json:"url"`
	Query   string   `json:"query"`
	Queries []string `json:"queries"`
	Pattern string   `json:"pattern"`
}
type webSource struct {
	URL     string `json:"url"`
	Title   string `json:"title,omitempty"`
	Snippet string `json:"snippet,omitempty"`
}
type webReport struct {
	Action    string      `json:"action"`
	Queries   []string    `json:"queries,omitempty"`
	Pattern   string      `json:"pattern,omitempty"`
	Sources   []webSource `json:"sources,omitempty"`
	Truncated bool        `json:"truncated,omitempty"`
}

func displayValue(raw string, limit int, scrub func(string) string) string {
	text := scrub(strings.TrimSpace(raw))
	if len(text) <= limit {
		return text
	}
	return strings.ToValidUTF8(text[:limit], "") + "…"
}
func safeWebSource(row webSource, scrub func(string) string) (webSource, bool) {
	raw := strings.TrimSpace(row.URL)
	if len(raw) > maxSourceURLBytes || raw == "" || scrub(raw) != raw {
		return webSource{}, false
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return webSource{}, false
	}
	for key := range u.Query() {
		if privateResultKey(key) {
			return webSource{}, false
		}
	}
	return webSource{URL: u.String(), Title: displayValue(row.Title, 320, scrub), Snippet: displayValue(row.Snippet, 600, scrub)}, true
}
func (w *webReport) addSource(row webSource, scrub func(string) string) {
	source, ok := safeWebSource(row, scrub)
	if !ok {
		return
	}
	for i, prior := range w.Sources {
		if prior.URL != source.URL {
			continue
		}
		if prior.Title == "" && source.Title != "" {
			w.Sources[i] = source
		}
		return
	}
	w.Sources = append(w.Sources, source)
}
func (w *webReport) addQueries(a webAction, fallback string, scrub func(string) string) {
	seen := map[string]bool{}
	for _, q := range append([]string{firstNonEmpty(a.Query, fallback)}, a.Queries...) {
		if len(w.Queries) >= maxSearchQueries {
			w.Truncated = true
			break
		}
		text := displayValue(q, 512, scrub)
		if text == "" || seen[text] {
			continue
		}
		seen[text] = true
		w.Queries = append(w.Queries, text)
	}
}
func (w *webReport) pack() string {
	for {
		body, err := json.Marshal(w)
		if err != nil {
			return ""
		}
		if len(body) <= maxWebReport {
			return string(body)
		}
		w.Truncated = true
		if len(w.Sources) > 0 {
			w.Sources = w.Sources[:len(w.Sources)-1]
			continue
		}
		if len(w.Queries) == 0 {
			return ""
		}
		w.Queries = w.Queries[:len(w.Queries)-1]
	}
}
func webDetails(item *codexItemPayload, scrub func(string) string) (string, string) {
	var a webAction
	if len(item.Action) > 0 && json.Unmarshal(item.Action, &a) != nil {
		a = webAction{}
	}
	w := webReport{Action: a.Type}
	var label string
	switch a.Type {
	case "openPage", "findInPage":
		w.addSource(webSource{URL: a.URL}, scrub)
		if len(w.Sources) > 0 {
			label = w.Sources[0].URL
		}
		if a.Type == "findInPage" {
			w.Pattern = displayValue(a.Pattern, 512, scrub)
			label = firstNonEmpty(w.Pattern, label)
		}
	default:
		w.Action = codexActionSearch
		w.addQueries(a, item.Query, scrub)
		if len(w.Queries) > 0 {
			label = w.Queries[0]
		}
	}
	for i, raw := range item.Results {
		if i >= maxSourceCandidates || len(w.Sources) >= maxSearchSources {
			w.Truncated = true
			break
		}
		var row webSource
		if len(raw) > maxSourceRowBytes || json.Unmarshal(raw, &row) != nil {
			continue
		}
		w.addSource(row, scrub)
	}
	return label, w.pack()
}

func privateResultKey(key string) bool {
	normalized := strings.NewReplacer("_", "", "-", "", " ", "").Replace(strings.ToLower(key))
	switch normalized {
	case "authorization", "cookie", "setcookie", "apikey", "token", "idtoken", "accesstoken", "refreshtoken", "password", "passphrase", "secret", "clientsecret", "privatekey", "credential", "credentials", "signature", "xamzsignature":
		return true
	}
	return false
}

func cleanToolValue(value any, scrub func(string) string, depth int) any {
	if depth > maxSearchDepth {
		return "[truncated]"
	}
	switch v := value.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		for key, field := range v {
			if key == "_meta" || privateResultKey(key) {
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
func scrubAppValue(value json.RawMessage, scrub func(string) string) json.RawMessage {
	if len(value) == 0 || len(value) > maxSearchResultBytes {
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
func toolInput(raw json.RawMessage, scrub func(string) string) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	if len(raw) > maxToolInput {
		return "args: " + omittedToolInput
	}
	data := scrubAppValue(raw, scrub)
	if len(data) == 0 || len(data) > maxToolInput {
		return "args: " + omittedToolInput
	}
	return "args: " + string(data)
}
func toolResult(raw json.RawMessage, scrub func(string) string) (string, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return "", false
	}
	var result mcpwire.Result
	if json.Unmarshal(raw, &result) != nil || (result.Content == nil && len(result.Structured) == 0) {
		return string(scrubAppValue(raw, scrub)), result.Failed
	}
	text := scrub(mcpwire.Summary(result))
	data := scrubAppValue(result.Structured, scrub)
	if len(data) == 0 || string(data) == "null" {
		return text, result.Failed
	}
	if text == "" || text == string(data) {
		return string(data), result.Failed
	}
	return text + "\n\n" + string(data), result.Failed
}
