package decision

import (
	"strings"
	"testing"
)

func TestRejectPartialAmbiguousAndUnsupportedAnswers(t *testing.T) {
	for _, test := range []struct{ provider, body string }{
		{google, `{"answers":{}}`},
		{typeSafe, strings.Replace(mapped, `"q"`, `"unknown"`, 1)},
		{typeSafe, strings.Replace(mapped, `"q":`, `"q":{},"q":`, 1)},
		{google, strings.Replace(mapped, `"q":`, `"other":{},"q":`, 1)},
		{typeSafe, strings.Replace(mapped, `"choice":"a"`, `"choice":"b"`, 1)},
		{google, strings.Replace(mapped, `"choice":"a"`, `"choice":"z"`, 1)},
		{typeSafe, strings.Replace(mapped, `"a":0.9`, `"a":0.9,"a":0.9`, 1)},
		{typeSafe, strings.Replace(mapped, `"b":0.1`, `"b":null`, 1)},
		{typeSafe, strings.Replace(mapped, `"b":0.1`, `"other":0.1`, 1)},
		{typeSafe, strings.Replace(mapped, `"b":0.1`, `"b":0.4`, 1)},
		{google, strings.Replace(mapped, `"confidence":0.8,`, "", 1)},
		{google, strings.Replace(mapped, `0.8`, `1e9999`, 1)},
		{openAI, strings.Replace(named, `"choice","choice"`, `"refusal","choice"`, 1)},
		{openAI, strings.Replace(named, `"value":"b"`, `"value":"a"`, 1)},
		{openAI, strings.Replace(named, `"probability":0.1`, `"probability":-0.1`, 1)},
		{openAI, strings.Replace(named, `0.9},{"value":"b","probability":0.1`, `1},{"value":"b"`, 1)},
		{openAI, strings.Replace(named, `"probability":0.9`, `"probability":null`, 1)},
		{openAI, strings.Replace(named, `"name":"q"`, `"name":"q","name":"q"`, 1)},
		{openAI, strings.Replace(named, `[{"name"`, `[{"name":"q"},{"name"`, 1)},
		{openAI, strings.Replace(named, `"probability":0.9`, `"probability":1.1`, 1)},
		{openAI, strings.Replace(named, `0.8`, `null`, 1)},
	} {
		if result, err := sample().decode(test.provider, []byte(test.body)); err == nil || result != nil {
			t.Fatalf("accepted %s", test.body)
		}
	}
}

func TestExplicitZeroProbability(t *testing.T) {
	const body = `{"answers":{"q":{"type":"choice","choice":"a","confidence":0,"probabilities":{"a":1,"b":0}}}}`
	result, err := sample().decode(google, []byte(body))
	if err != nil {
		t.Fatal(err)
	}
	if value, ok := result["q"].Probabilities["b"]; !ok || value != 0 || result["q"].Confidence != 0 {
		t.Fatal("zero probability or confidence was lost")
	}
	null := strings.Replace(body, `"b":0`, `"b":null`, 1)
	if result, err := sample().decode(google, []byte(null)); err == nil || result != nil {
		t.Fatal("null probability treated as zero")
	}
}

func TestRequireWholeBatch(t *testing.T) {
	b := sample()
	b.Questions["other"] = b.Questions["q"]
	if result, err := b.decode(typeSafe, []byte(mapped)); err == nil || result != nil {
		t.Fatal("partial batch accepted")
	}
	answer := strings.TrimSuffix(strings.TrimPrefix(mapped, `{"answers":{"q":`), "}}")
	complete := `{"answers":{"other":` + answer + `,"q":` + answer + `}}`
	got, err := b.decode(typeSafe, []byte(complete))
	if err != nil || len(got) != 2 || got["q"].Choice != "a" || got["other"].Confidence != 0.8 {
		t.Fatal(got, err)
	}
}
