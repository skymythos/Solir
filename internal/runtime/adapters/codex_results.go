package adapters

import (
	"encoding/json"
	"net/url"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

const (
	maxSourceURLBytes   = 4096
	maxSearchQueries    = 12
	maxSourceCandidates = 100
	maxSearchSources    = 24
	maxSourceRowBytes   = 128 << 10
)

const codexActionSearch = "search"

const (
	maxToolInput     = mcpwire.MaxToolInputBytes
	maxWebReport     = 36 << 10
	omittedToolInput = mcpwire.OmittedToolInput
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
		if mcpwire.IsPrivateResultKey(key) {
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

func toolInput(raw json.RawMessage, scrub func(string) string) string {
	return mcpwire.FormatToolInput(raw, scrub)
}

func toolResult(raw json.RawMessage, scrub func(string) string) (string, bool) {
	return mcpwire.FormatToolResult(raw, scrub)
}
