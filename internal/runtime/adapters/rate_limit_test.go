package adapters

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

func TestClassifyRateLimitTextAndRetryAfter(t *testing.T) {
	cases := []struct {
		name           string
		provider       string
		text           string
		wantMatch      bool
		wantRetryAfter time.Duration
		wantResetAt    int64
	}{
		{
			name:           "http 429 with retry-after seconds",
			provider:       "claude",
			text:           "HTTP 429 Too Many Requests; Retry-After: 45",
			wantMatch:      true,
			wantRetryAfter: 45 * time.Second,
		},
		{
			name:           "claude hit your limit with minutes",
			provider:       "Claude",
			text:           "You've hit your limit. Please try again in 15 minutes.",
			wantMatch:      true,
			wantRetryAfter: 15 * time.Minute,
		},
		{
			name:           "codex usage limit with hours",
			provider:       "codex",
			text:           "Usage limit reached, resets in 2 hours",
			wantMatch:      true,
			wantRetryAfter: 2 * time.Hour,
		},
		{
			name:           "rate_limit_error with short s unit",
			provider:       "claude",
			text:           "rate_limit_error: retry in 90s",
			wantMatch:      true,
			wantRetryAfter: 90 * time.Second,
		},
		{
			name:      "gemini resource_exhausted",
			provider:  "agy",
			text:      "RESOURCE_EXHAUSTED: Quota exceeded for requests",
			wantMatch: true,
		},
		{
			name:      "anthropic overloaded_error",
			provider:  "claude",
			text:      "overloaded_error: Overloaded",
			wantMatch: true,
		},
		{
			name:        "explicit reset unix timestamp",
			provider:    "codex",
			text:        "rate limit reached, resets_at=1700001234",
			wantMatch:   true,
			wantResetAt: 1700001234,
		},
		{
			name:      "non-rate-limit error with 4290 substring",
			provider:  "codex",
			text:      "syntax error near line 4290 in file.go",
			wantMatch: false,
		},
		{
			name:      "empty text",
			provider:  "claude",
			text:      "   ",
			wantMatch: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ClassifyRateLimitText(tc.provider, tc.text)
			if !tc.wantMatch {
				if got != nil {
					t.Fatalf("expected nil RateLimitError, got %+v", got)
				}
				return
			}
			if got == nil {
				t.Fatalf("expected RateLimitError for %q, got nil", tc.text)
			}
			if got.RetryAfter != tc.wantRetryAfter {
				t.Fatalf("RetryAfter=%v, want %v", got.RetryAfter, tc.wantRetryAfter)
			}
			if got.ResetAtUnix != tc.wantResetAt {
				t.Fatalf("ResetAtUnix=%d, want %d", got.ResetAtUnix, tc.wantResetAt)
			}
			wrapped := fmt.Errorf("turn failed: %w", got)
			rl, ok := IsRateLimitError(wrapped)
			if !ok || rl != got {
				t.Fatalf("expected IsRateLimitError to unwrap %+v, got ok=%v rl=%+v", got, ok, rl)
			}
		})
	}
}

func TestClaudeAdapterClassifiesRateLimitErrors(t *testing.T) {
	parsed := &parsedTurnRequest{
		sessionID: "sess-1",
		toolID:    "claude",
		scrub:     identityScrub,
		sink:      noopSink,
	}

	state := &claudeTurnState{}
	handleClaudeErrorRecord(claudeNDJSONRecord{
		Type: "error",
		Error: &claudeErrorBody{
			Type:    "rate_limit_error",
			Message: "Too many requests; retry-after: 60",
		},
	}, parsed, state)
	rl, ok := IsRateLimitError(state.turnErr)
	if !ok || rl.Provider != "claude" || rl.RetryAfter != time.Minute {
		t.Fatalf("expected claude RateLimitError (60s), got ok=%v err=%v", ok, state.turnErr)
	}

	exitState := &claudeTurnState{}
	ring := agentio.NewStderr(agentio.DefaultStderrCap)
	ring.AppendLine("Error 429: overloaded_error, try again in 30 seconds")
	_, err := finalizeClaudeTurn(parsed, exitState, ring, nil, errors.New("exit status 1"), nil)
	rlExit, ok := IsRateLimitError(err)
	if !ok || rlExit.RetryAfter != 30*time.Second {
		t.Fatalf("expected finalizeClaudeTurn RateLimitError (30s), got ok=%v err=%v", ok, err)
	}
}

func TestCodexAdapterClassifiesRateLimitErrors(t *testing.T) {
	parsed := &parsedTurnRequest{
		sessionID: "sess-codex",
		toolID:    "codex",
		scrub:     identityScrub,
		sink:      noopSink,
	}

	state := &codexTurnState{}
	errNotifRaw := json.RawMessage(`{"willRetry":false,"error":{"message":"You have hit your usage limit. Try again in 10 minutes.","codexErrorInfo":{"type":"usageLimitExceeded"}}}`)
	handleCodexErrorNotification(errNotifRaw, parsed, state)
	turnDoneRaw := json.RawMessage(`{"status":"failed"}`)
	err := handleCodexTurnCompleted(turnDoneRaw, parsed, state)
	rl, ok := IsRateLimitError(err)
	if !ok || rl.Provider != "codex" || rl.RetryAfter != 10*time.Minute {
		t.Fatalf("expected codex RateLimitError (10m), got ok=%v err=%v", ok, err)
	}

	directState := &codexTurnState{}
	directRaw := json.RawMessage(`{"turn":{"status":"failed","error":{"message":"HTTP 429 rate limit exceeded, retry-after: 120"}}}`)
	directErr := handleCodexTurnCompleted(directRaw, parsed, directState)
	rlDirect, ok := IsRateLimitError(directErr)
	if !ok || rlDirect.RetryAfter != 2*time.Minute {
		t.Fatalf("expected direct codex RateLimitError (2m), got ok=%v err=%v", ok, directErr)
	}
}

func TestACPPoolClassifiesRateLimitErrors(t *testing.T) {
	parsed := &parsedTurnRequest{
		sessionID: "sess-acp",
		toolID:    "agy",
		scrub:     identityScrub,
		sink:      noopSink,
	}
	state := &acpTurnState{}
	_, err := handleACPPromptDone(agentio.Reply{
		Err: &agentio.RPCError{
			Code:    -32000,
			Message: "request failed",
			Data:    json.RawMessage(`{"status":"RESOURCE_EXHAUSTED","detail":"quota exceeded, retry in 45 seconds"}`),
		},
	}, parsed, state)
	rl, ok := IsRateLimitError(err)
	if !ok || rl.Provider != "agy" || rl.RetryAfter != 45*time.Second {
		t.Fatalf("expected ACP RateLimitError (45s), got ok=%v err=%v", ok, err)
	}
}
