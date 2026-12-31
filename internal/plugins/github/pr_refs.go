package github

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const pullRequestPathFields = 4

var (
	shorthandPRPattern = regexp.MustCompile(`([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)#([0-9]+)`)
	urlPRPattern       = regexp.MustCompile(`https?://[^\s<>"'()]+/pull/[0-9]+[^\s<>"'()]*`)
)

type PRRef struct {
	Host   string `json:"host"`
	Owner  string `json:"owner"`
	Repo   string `json:"repo"`
	Number int    `json:"number"`
	URL    string `json:"url"`
}

func NormalizeHost(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return "github.com"
	}
	if strings.ContainsAny(trimmed, " \t\r\n/\\:@") {
		return "github.com"
	}
	return trimmed
}

func ParsePRRef(raw, defaultHost string) (PRRef, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return PRRef{}, errors.New("pull request reference is required")
	}
	if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") {
		return parsePRURL(trimmed)
	}
	return parsePRShorthand(trimmed, defaultHost)
}

func parsePRURL(raw string) (PRRef, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return PRRef{}, errors.New("invalid pull request URL")
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(parts) < pullRequestPathFields || parts[2] != "pull" {
		return PRRef{}, errors.New("URL is not a pull request path")
	}
	num, err := strconv.Atoi(parts[3])
	if err != nil || num <= 0 {
		return PRRef{}, errors.New("invalid pull request number")
	}
	host := strings.ToLower(u.Hostname())
	owner := strings.TrimSpace(parts[0])
	repo := strings.TrimSpace(parts[1])
	if owner == "" || repo == "" {
		return PRRef{}, errors.New("invalid repository owner or name")
	}
	return PRRef{
		Host:   host,
		Owner:  owner,
		Repo:   repo,
		Number: num,
		URL:    fmt.Sprintf("https://%s/%s/%s/pull/%d", host, owner, repo, num),
	}, nil
}

func parsePRShorthand(raw, defaultHost string) (PRRef, error) {
	m := shorthandPRPattern.FindStringSubmatch(raw)
	if len(m) != 4 || m[0] != raw {
		return PRRef{}, fmt.Errorf("invalid pull request reference %q", raw)
	}
	num, err := strconv.Atoi(m[3])
	if err != nil || num <= 0 {
		return PRRef{}, errors.New("invalid pull request number")
	}
	host := NormalizeHost(defaultHost)
	return PRRef{
		Host:   host,
		Owner:  m[1],
		Repo:   m[2],
		Number: num,
		URL:    fmt.Sprintf("https://%s/%s/%s/pull/%d", host, m[1], m[2], num),
	}, nil
}

func ExtractPRRefs(text, defaultHost string) []PRRef {
	seen := make(map[string]struct{})
	var out []PRRef
	for _, rawURL := range urlPRPattern.FindAllString(text, -1) {
		cleaned := strings.TrimRight(rawURL, ".,;:!?")
		if ref, err := parsePRURL(cleaned); err == nil {
			if _, exists := seen[ref.URL]; !exists {
				seen[ref.URL] = struct{}{}
				out = append(out, ref)
			}
		}
	}
	for _, m := range shorthandPRPattern.FindAllString(text, -1) {
		if ref, err := parsePRShorthand(m, defaultHost); err == nil {
			if _, exists := seen[ref.URL]; !exists {
				seen[ref.URL] = struct{}{}
				out = append(out, ref)
			}
		}
	}
	return out
}

func ObservationKey(ref PRRef) string {
	return fmt.Sprintf("%s/%s/%s#%d", ref.Host, ref.Owner, ref.Repo, ref.Number)
}

func ComputePRSignature(st PRStatus) string {
	checks := make([]string, 0, len(st.Checks))
	for _, ch := range st.Checks {
		status := strings.ToUpper(strings.TrimSpace(ch.Status))
		conclusion := strings.ToUpper(strings.TrimSpace(ch.Conclusion))
		if status == checkQueued || status == checkInProgress {
			status = checksPending
		}
		checks = append(checks, fmt.Sprintf("%q:%q:%q:%q:%q:%t:%q:%q", ch.Kind, ch.AppID, ch.ID, ch.HeadSHA, ch.Name, ch.Required, status, conclusion))
	}
	slices.Sort(checks)
	payload := fmt.Sprintf("%q:%q:%q:%q:%t:%q:%q",
		strings.ToUpper(st.State), st.HeadSHA, strings.ToUpper(st.Mergeable),
		strings.ToUpper(st.ReviewDecision), st.Merged, st.ChecksState, checks)
	sum := sha256.Sum256([]byte(payload))
	return hex.EncodeToString(sum[:16])
}
