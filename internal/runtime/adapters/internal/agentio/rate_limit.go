package agentio

import (
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	retryAfterGroups = 3
	resetTimeGroups  = 2
)

type RateLimitError struct {
	Provider    string
	RetryAfter  time.Duration
	ResetAtUnix int64
	RawMessage  string
}

func (e *RateLimitError) Error() string {
	if e == nil {
		return ""
	}
	if msg := strings.TrimSpace(e.RawMessage); msg != "" {
		return msg
	}
	if p := strings.TrimSpace(e.Provider); p != "" {
		return p + " rate limit exceeded"
	}
	return "rate limit exceeded"
}

func IsRateLimitError(err error) (*RateLimitError, bool) {
	if err == nil {
		return nil, false
	}
	var rl *RateLimitError
	if errors.As(err, &rl) && rl != nil {
		return rl, true
	}
	return nil, false
}

var (
	rateLimit429RE      = regexp.MustCompile(`\b429\b`)
	retryAfterHeaderRE  = regexp.MustCompile(`(?i)retry[-_ ]?after\s*[:=]?\s*(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)?\b`)
	retryAfterPhraseRE  = regexp.MustCompile(`(?i)(?:retry\s+in|try\s+again\s+in|wait|resets?\s+in)\s+(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b`)
	resetAtUnixRE       = regexp.MustCompile(`(?i)resets?[_ ]?at\s*[:=]?\s*(\d{10})\b`)
	rateLimitIndicators = []string{
		"rate_limit",
		"rate limit",
		"rate-limit",
		"ratelimitexceeded",
		"usage limit",
		"usage_limit",
		"usagelimitexceeded",
		"hit your limit",
		"quota exceeded",
		"resource_exhausted",
		"overloaded_error",
		"too many requests",
	}
)

func ClassifyRateLimitText(normalizedProvider, text string) *RateLimitError {
	raw := strings.TrimSpace(text)
	if raw == "" {
		return nil
	}
	if !matchesRateLimitText(strings.ToLower(raw)) {
		return nil
	}
	return &RateLimitError{
		Provider:    normalizedProvider,
		RetryAfter:  parseRetryAfterDuration(raw),
		ResetAtUnix: parseResetAtUnix(raw),
		RawMessage:  raw,
	}
}

func matchesRateLimitText(lower string) bool {
	if rateLimit429RE.MatchString(lower) {
		return true
	}
	for _, needle := range rateLimitIndicators {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

func parseRetryAfterDuration(raw string) time.Duration {
	if m := retryAfterHeaderRE.FindStringSubmatch(raw); len(m) >= retryAfterGroups {
		return buildRetryDuration(m[1], m[2])
	}
	if m := retryAfterPhraseRE.FindStringSubmatch(raw); len(m) >= retryAfterGroups {
		return buildRetryDuration(m[1], m[2])
	}
	return 0
}

func buildRetryDuration(numStr, unitStr string) time.Duration {
	n, err := strconv.Atoi(numStr)
	if err != nil || n <= 0 {
		return 0
	}
	return time.Duration(n) * parseDurationUnit(unitStr)
}

func parseDurationUnit(raw string) time.Duration {
	u := strings.ToLower(strings.TrimSpace(raw))
	if strings.HasPrefix(u, "h") {
		return time.Hour
	}
	if strings.HasPrefix(u, "m") {
		return time.Minute
	}
	return time.Second
}

func parseResetAtUnix(raw string) int64 {
	m := resetAtUnixRE.FindStringSubmatch(raw)
	if len(m) < resetTimeGroups {
		return 0
	}
	ts, err := strconv.ParseInt(m[1], 10, 64)
	if err != nil || ts <= 0 {
		return 0
	}
	return ts
}

func ClassifyErrorWithContext(normalizedProvider, displayMsg, extra string) error {
	probe := displayMsg
	if trimmed := strings.TrimSpace(extra); trimmed != "" {
		probe = trimmed + ": " + displayMsg
	}
	if rl := ClassifyRateLimitText(normalizedProvider, probe); rl != nil {
		rl.RawMessage = strings.TrimSpace(displayMsg)
		return rl
	}
	return errors.New(displayMsg)
}
