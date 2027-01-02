package adapters

import (
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

type RateLimitError = agentio.RateLimitError

func IsRateLimitError(err error) (*RateLimitError, bool) {
	return agentio.IsRateLimitError(err)
}

func ClassifyRateLimitText(provider, text string) *RateLimitError {
	return agentio.ClassifyRateLimitText(normalizeToolID(provider), text)
}

func classifyErrorWithContext(provider, displayMsg, extra string) error {
	return agentio.ClassifyErrorWithContext(normalizeToolID(provider), displayMsg, extra)
}
