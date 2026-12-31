package github

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestCheckRollupBindsRequiredAttemptsToCurrentCommit(t *testing.T) {
	const response = `{"headRefOid":"current","commits":{"nodes":[{"commit":{"oid":"current","statusCheckRollup":{"state":"SUCCESS","contexts":{"pageInfo":{"hasNextPage":false},"totalCount":2,"nodes":[{"__typename":"CheckRun","id":"id1","checkSuite":{"app":{"id":"app"}},"name":"test","isRequired":true,"status":"COMPLETED","conclusion":"SUCCESS"},{"__typename":"StatusContext","id":"id2","context":"lint","isRequired":true,"state":"SUCCESS"}]}}}}]}}`
	cases := []struct {
		name, from, to, want string
	}{
		{"complete", "", "", checksSuccessful},
		{"stale", `"oid":"current"`, `"oid":"previous"`, checksUnknown},
		{"missing head", `"headRefOid":"current"`, `"headRefOid":""`, checksUnknown},
		{"truncated", "false", "true", checksUnknown},
		{"missing page", `"hasNextPage":false`, "", checksUnknown},
		{"incomplete", `"totalCount":2`, `"totalCount":3`, checksUnknown},
		{"no required checks", `"isRequired":true`, `"isRequired":false`, checksUnknown},
		{"unset requirements", `"isRequired":true`, `"isRequired":null`, checksUnknown},
		{"missing attempt", "id1", "", checksUnknown},
		{"missing app", `"id":"app"`, `"id":""`, checksUnknown},
		{"ambiguous identity", "id2", "id1", checksUnknown},
		{"skipped", `"conclusion":"SUCCESS"`, `"conclusion":"SKIPPED"`, checksUnknown},
		{"unfinished", "COMPLETED", "IN_PROGRESS", checksUnknown},
		{"failed rollup", `"state":"SUCCESS"`, `"state":"FAILURE"`, checksFailed},
		{"pending rollup", `"state":"SUCCESS"`, `"state":"PENDING"`, checksPending},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var node gqlPRStatusNode
			if err := json.Unmarshal([]byte(strings.ReplaceAll(response, tc.from, tc.to)), &node); err != nil {
				t.Fatal(err)
			}
			st := node.toPRStatus(PRRef{})
			if st.ChecksState != tc.want || tc.name == "stale" && len(st.Checks) != 0 {
				t.Fatalf("expected %s, got %+v", tc.want, st)
			}
		})
	}
}

func TestRerunAndAmbiguousChecksInvalidatePriorSuccess(t *testing.T) {
	a := PRCheck{ID: "one", Kind: checkRun, Name: "build", AppID: "app", Required: true, HeadSHA: "head", Status: githubCompleted, Conclusion: checksSuccessful}
	b := a
	b.ID = "two"
	if requiredChecksState("head", nil, checksSuccessful) == checksSuccessful ||
		requiredChecksState("head", []PRCheck{a, b}, checksSuccessful) == checksSuccessful ||
		requiredChecksState("wrong", []PRCheck{a}, checksSuccessful) == checksSuccessful {
		t.Fatal("empty, ambiguous or stale evidence passed")
	}
	if ComputePRSignature(PRStatus{Checks: []PRCheck{a}}) == ComputePRSignature(PRStatus{Checks: []PRCheck{b}}) {
		t.Fatal("successful rerun reused old attempt identity")
	}
	b.AppID = "other"
	if requiredChecksState("head", []PRCheck{a, b}, checksSuccessful) != checksSuccessful {
		t.Fatal("distinct required apps should have distinct identities")
	}
	b.Status = "IN_PROGRESS"
	if requiredChecksState("head", []PRCheck{a, b}, checksSuccessful) == checksSuccessful {
		t.Fatal("incomplete required check was masked by same-name successful check")
	}
}

func TestRESTChecksWithNoRequiredSetCannotProveSuccess(t *testing.T) {
	ref, err := ParsePRRef("org/repo#1", "github.com")
	if err != nil {
		t.Fatal(err)
	}
	client := Client{HTTPClient: &http.Client{Transport: pollTransport(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Path {
		case "/graphql":
			return pollResponse(`{"errors":[{"message":"unavailable"}]}`), nil
		case "/repos/org/repo/pulls/1":
			return pollResponse(`{"state":"open","head":{"sha":"head"}}`), nil
		case "/repos/org/repo/commits/head/check-runs":
			return pollResponse(`{"check_runs":[{"id":1,"name":"build","head_sha":"stale","status":"completed","conclusion":"success"},{"id":2,"name":"build","head_sha":"head","status":"completed","conclusion":"success"}]}`), nil
		}
		return nil, context.Canceled
	})}}
	st, err := client.GetPRStatus(t.Context(), ref, "authorized")
	if err != nil || st.ChecksState != checksUnknown || len(st.Checks) != 1 || st.Checks[0].ID != "2" {
		t.Fatalf("unexpected REST evidence %+v, %v", st, err)
	}
}
