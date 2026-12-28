package clef

import (
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
)

type parsedCLIOutput struct {
	Text  string
	Usage *clefpb.ContextUsage
}

func parseCLIOutputAndUsage(toolID, model, rawOut string) parsedCLIOutput {
	trimmed := strings.TrimSpace(rawOut)
	if trimmed == "" {
		return parsedCLIOutput{}
	}
	cli := strings.ToLower(strings.TrimSpace(toolID))
	var result parsedCLIOutput
	var matched bool
	switch cli {
	case "claude", "agy":
		result.Text, result.Usage, matched = projection.ClaudeOutput(cli, model, trimmed)
	case "codex":
		result.Text, result.Usage, matched = projection.CodexOutput(cli, model, trimmed)
	case "gemini", "qwen":
		result.Text, result.Usage, matched = projection.GeminiOutput(cli, model, trimmed)
		if !matched && cli == "qwen" {
			result.Text, result.Usage, matched = projection.ClaudeOutput(cli, model, trimmed)
		}
	}
	if !matched {
		return parsedCLIOutput{Text: trimmed}
	}
	return result
}
