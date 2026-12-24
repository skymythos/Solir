package adapters

import (
	"encoding/json"
	"strings"
	"testing"
)

func cardEvent(t *testing.T, method, input string) CanonicalEvent {
	t.Helper()
	var out CanonicalEvent
	parsed := &parsedTurnRequest{scrub: func(s string) string { return strings.ReplaceAll(s, "private-word", "[masked]") }, sink: func(e CanonicalEvent) { out = e }}
	handleCodexItemEvent(method, json.RawMessage(input), parsed, &codexTurnState{})
	if out.ToolKind == "" {
		t.Fatal("missing result")
	}
	return out
}
func TestCodexMCPDetails(t *testing.T) {
	request := `{"item":{"type":"mcpToolCall","id":"c1","arguments":{"q":"private-word","auth":{"api_key":"input-secret"},"_meta":{"tag":1}},"server":"db","tool":"list","result":{"_meta":{"secret":"raw-result"},"content":[{"type":"text","text":"Two rows"},{"type":"resource","resource":{"uri":"https://invalid","text":"secret-resource"}}],"structuredContent":[{"name":"A","token":"hidden"},{"name":"B","password":"also-hidden"}]}}}`
	start := cardEvent(t, "item/started", request)
	if start.Text != `args: {"auth":{},"q":"[masked]"}` || start.ToolStatus != "running" {
		t.Fatal("unscrubbed start")
	}
	end := cardEvent(t, "item/completed", request)
	if end.ToolStatus != "completed" || end.Title != "db/list" || end.Text != start.Text+"\n\nTwo rows\n\n"+`[{"name":"A"},{"name":"B"}]` {
		t.Fatalf("unexpected result %q", end.Text)
	}
	failed := cardEvent(t, "item/completed", `{"item":{"type":"mcpToolCall","id":"f","result":{"isError":true,"content":[{"type":"text","text":"failed"}]}}}`)
	if !failed.IsError || failed.ToolStatus != "failed" || failed.Text != "failed" {
		t.Fatal("failure buried")
	}
	if toolInput(json.RawMessage(strings.Repeat("x", maxToolInput+1)), identityScrub) != "args: "+omittedToolInput {
		t.Fatal("unbounded input")
	}
}
func TestCodexWebDetails(t *testing.T) {
	ev := cardEvent(t, "item/completed", `{"item":{"type":"webSearch","id":"w","action":{"type":"search","query":"q","queries":["q","private-word"]},"results":[{"url":"https://example.org/a","title":"Source","snippet":"private-word"},{"url":"https://example.org/a"},{"url":"http://u:p@example.org/"},{"url":"https://example.org/?access_token=secret"},{"url":"file:///etc/a"},{"url":"javascript:alert()"},{"url":"https://example.org/private-word"},null,3,{}]}}`)
	var report webReport
	if json.Unmarshal([]byte(ev.Text), &report) != nil || len(report.Sources) != 1 || report.Sources[0].Title != "Source" || strings.Join(report.Queries, " ") != "q [masked]" || report.Sources[0].Snippet != "[masked]" {
		t.Fatalf("%+v", report)
	}
	for _, a := range []string{"openPage", "findInPage"} {
		ev = cardEvent(t, "item/completed", `{"item":{"type":"webSearch","id":"wa","action":{"type":"`+a+`","pattern":"sample","url":"https://example.org/a"}}}`)
		var got webReport
		if json.Unmarshal([]byte(ev.Text), &got) != nil || got.Action != a || len(got.Sources) != 1 {
			t.Fatal(ev.Text)
		}
		if a == "findInPage" && ev.Title != "sample" {
			t.Fatal(ev.Title)
		}
	}
	var many []json.RawMessage
	for i := range 100 {
		row, err := json.Marshal(webSource{URL: "https://example.org/" + strings.Repeat("x", 3600) + string(rune(65+i))})
		if err != nil {
			t.Fatal(err)
		}
		many = append(many, row)
	}
	_, body := webDetails(&codexItemPayload{Query: "Q", Results: many}, identityScrub)
	if len(body) > maxWebReport || json.Unmarshal([]byte(body), &report) != nil || !report.Truncated || len(report.Sources) < 1 {
		t.Fatal("report cut inside a record")
	}
}
