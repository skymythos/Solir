package github

import "strings"

const (
	checkRun         = "CheckRun"
	checkQueued      = "QUEUED"
	checkInProgress  = "IN_PROGRESS"
	statusContext    = "StatusContext"
	checksUnknown    = "UNKNOWN"
	checksPending    = "PENDING"
	checksFailed     = "FAILED"
	checksSuccessful = "SUCCESS"
)

type gqlCheckRollup struct {
	State    string `json:"state"`
	Contexts struct {
		TotalCount int `json:"totalCount"`
		PageInfo   struct {
			HasNextPage *bool `json:"hasNextPage"`
		} `json:"pageInfo"`
		Nodes []gqlCheck `json:"nodes"`
	} `json:"contexts"`
}

type gqlCheck struct {
	TypeName   string `json:"__typename"`
	ID         string `json:"id"`
	Name       string `json:"name"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	DetailsURL string `json:"detailsUrl"`
	Context    string `json:"context"`
	State      string `json:"state"`
	TargetURL  string `json:"targetUrl"`
	Required   *bool  `json:"isRequired"`
	Suite      struct {
		App struct {
			ID string `json:"id"`
		} `json:"app"`
	} `json:"checkSuite"`
}

func (n gqlCheck) check(sha string) PRCheck {
	c := PRCheck{
		HeadSHA: sha, ID: n.ID, Kind: n.TypeName, AppID: n.Suite.App.ID,
		Name: n.Name, Status: n.Status, Conclusion: n.Conclusion, DetailsURL: n.DetailsURL,
		Required: n.Required != nil && *n.Required,
	}
	if n.TypeName == statusContext {
		c.Name = n.Context
		c.Status = githubCompleted
		c.Conclusion = n.State
		c.DetailsURL = n.TargetURL
	}
	return c
}

type checkIdentity struct {
	kind, appID, name string
}

func (rollup *gqlCheckRollup) snapshot(head string) ([]PRCheck, string) {
	contexts := rollup.Contexts
	checks := make([]PRCheck, 0, len(contexts.Nodes))
	complete := contexts.PageInfo.HasNextPage != nil && !*contexts.PageInfo.HasNextPage && contexts.TotalCount == len(contexts.Nodes)
	for _, node := range contexts.Nodes {
		checks = append(checks, node.check(head))
		complete = complete && node.Required != nil
	}
	if !complete {
		return checks, checksUnknown
	}
	return checks, requiredChecksState(head, checks, rollup.State)
}

func distinctAttempts(head string, checks []PRCheck) bool {
	seen := make(map[checkIdentity]bool)
	attempts := make(map[string]bool)
	for _, c := range checks {
		key := checkIdentity{c.Kind, c.AppID, strings.TrimSpace(c.Name)}
		if c.HeadSHA != head || c.ID == "" || key.name == "" || seen[key] || attempts[c.ID] {
			return false
		}
		if c.Kind != statusContext && (c.Kind != checkRun || c.AppID == "") {
			return false
		}
		seen[key] = true
		attempts[c.ID] = true
	}
	return true
}

func requiredChecksState(head string, checks []PRCheck, rollup string) string {
	if head == "" || len(checks) == 0 || !distinctAttempts(head, checks) {
		return checksUnknown
	}
	switch rollup {
	case "FAILURE", "ERROR":
		return checksFailed
	case "EXPECTED", checksPending:
		return checksPending
	case checksSuccessful:
		return requiredSuccess(checks)
	}
	return checksUnknown
}

func requiredSuccess(checks []PRCheck) string {
	result := checksUnknown
	for _, c := range checks {
		if !c.Required {
			continue
		}
		if c.Status != githubCompleted || c.Conclusion != checksSuccessful {
			return checksUnknown
		}
		result = checksSuccessful
	}
	return result
}
