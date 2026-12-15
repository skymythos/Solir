package clef

import (
	"encoding/json"
	"testing"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestEnvelopeToStreamBlockUnwrapsPersistedAgyJSONAndPreservesToolID(t *testing.T) {
	rawAgy := `{"conversation_id":"conv-1","status":"SUCCESS","response":"## Summary\nLine one.\nLine two."}`
	payload, err := json.Marshal(map[string]string{"content": rawAgy})
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	blk, ok := envelopeToStreamBlock(sessionlog.EventEnvelope{
		SessionID: "sess-main-1",
		Seq:       2,
		Type:      "item.completed",
		BlockID:   "blk-a-1",
		BlockKind: sessionlog.BlockText,
		Payload:   payload,
		CreatedAt: time.Now().UTC(),
	}, "agy")
	if !ok || blk == nil {
		t.Fatalf("expected stream block")
	}
	if blk.GetToolId() != "agy" {
		t.Fatalf("expected fallback ToolId agy, got %q", blk.GetToolId())
	}
	if blk.GetContent() != "## Summary\nLine one.\nLine two." {
		t.Fatalf("expected unwrapped markdown, got %q", blk.GetContent())
	}

	userPayload, _ := json.Marshal(map[string]string{"role": "user", "content": `{"not_unwrapped":true}`})
	userBlk, ok := envelopeToStreamBlock(sessionlog.EventEnvelope{
		SessionID: "sess-main-1",
		Seq:       1,
		Type:      "chat.prompt",
		BlockID:   "blk-u-1",
		BlockKind: sessionlog.BlockText,
		Payload:   userPayload,
		CreatedAt: time.Now().UTC(),
	}, "agy")
	if !ok || userBlk.GetRole() != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER || userBlk.GetContent() != `{"not_unwrapped":true}` {
		t.Fatalf("unexpected user block: %+v", userBlk)
	}
}

func TestParseCLIOutputAndUsage(t *testing.T) {
	claudeRaw := `{
		"type": "result",
		"result": "Done inspecting auth.",
		"total_cost_usd": 0.0425,
		"usage": {"input_tokens": 1200, "cache_read_input_tokens": 3000, "cache_creation_input_tokens": 500, "output_tokens": 450},
		"modelUsage": {"claude-sonnet-4-6": {"contextWindow": 200000}}
	}`
	cl := parseCLIOutputAndUsage("claude", "claude-sonnet-4-6", claudeRaw)
	if cl.Text != "Done inspecting auth." || cl.Usage == nil {
		t.Fatalf("unexpected claude parse: %+v", cl)
	}
	if cl.Usage.TotalTokens != 5150 || cl.Usage.ContextWindow != 200000 || cl.Usage.CachedTokens != 3500 ||
		cl.Usage.CacheWriteTokens != 500 || cl.Usage.CostUsd != 0.0425 {
		t.Fatalf("unexpected claude usage: %+v", cl.Usage)
	}

	codexRaw := "{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Patch ready.\"}}\n" +
		"{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":14000,\"cached_input_tokens\":8000,\"cache_write_tokens\":1200,\"output_tokens\":600,\"cost_usd\":0.018}}\n"
	cx := parseCLIOutputAndUsage("codex", "gpt-5.3-codex", codexRaw)
	if cx.Text != "Patch ready." || cx.Usage == nil {
		t.Fatalf("unexpected codex parse: %+v", cx)
	}
	if cx.Usage.TotalTokens != 14600 || cx.Usage.ContextWindow != 400000 || cx.Usage.CachedTokens != 8000 ||
		cx.Usage.CacheWriteTokens != 1200 || cx.Usage.CostUsd != 0.018 {
		t.Fatalf("unexpected codex usage: %+v", cx.Usage)
	}

	geminiRaw := `{
		"response": "Analyzed 3 files.",
		"stats": {"models": {"gemini-2.5-pro": {"tokens": {"prompt": 21000, "cached": 12000, "candidates": 900, "total": 21900}}}}
	}`
	gm := parseCLIOutputAndUsage("gemini", "gemini-2.5-pro", geminiRaw)
	if gm.Text != "Analyzed 3 files." || gm.Usage == nil {
		t.Fatalf("unexpected gemini parse: %+v", gm)
	}
	if gm.Usage.TotalTokens != 21900 || gm.Usage.ContextWindow != 1048576 {
		t.Fatalf("unexpected gemini usage: %+v", gm.Usage)
	}

	agyRaw := `{
		"response": "## Project Analysis\nAll checks clean.",
		"usage": {"input_tokens": 18554, "output_tokens": 4735, "cache_read_tokens": 23897, "total_tokens": 23289}
	}`
	ag := parseCLIOutputAndUsage("agy", "gemini-4-neon", agyRaw)
	if ag.Text != "## Project Analysis\nAll checks clean." || ag.Usage == nil {
		t.Fatalf("unexpected agy parse: %+v", ag)
	}
	if ag.Usage.TotalTokens != 23289 || ag.Usage.CachedTokens != 23897 || ag.Usage.InputTokens != 18554 || ag.Usage.OutputTokens != 4735 {
		t.Fatalf("unexpected agy usage: %+v", ag.Usage)
	}

	plain := parseCLIOutputAndUsage("opencode", "claude-sonnet-4-6", "Plain response text")
	if plain.Text != "Plain response text" || plain.Usage != nil {
		t.Fatalf("expected plain text fallback, got %+v", plain)
	}

	qwenGeminiRaw := `{
		"response": "Qwen analyzed module.",
		"stats": {"models": {"qwen3-coder-plus": {"tokens": {"prompt": 4000, "cached": 1000, "candidates": 300, "total": 4300}}}}
	}`
	qg := parseCLIOutputAndUsage("qwen", "qwen3-coder-plus", qwenGeminiRaw)
	if qg.Text != "Qwen analyzed module." || qg.Usage == nil || qg.Usage.TotalTokens != 4300 || qg.Usage.ContextWindow != 262144 {
		t.Fatalf("unexpected qwen gemini-style parse: %+v", qg)
	}

	qwenClaudeRaw := `{
		"type": "result",
		"result": "Qwen claude-style done.",
		"usage": {"input_tokens": 1200, "output_tokens": 250, "total_tokens": 1450}
	}`
	qc := parseCLIOutputAndUsage("qwen", "qwen3-coder-flash", qwenClaudeRaw)
	if qc.Text != "Qwen claude-style done." || qc.Usage == nil || qc.Usage.TotalTokens != 1450 || qc.Usage.ContextWindow != 262144 {
		t.Fatalf("unexpected qwen claude-style parse: %+v", qc)
	}

	claudeNoCredRaw := `{
		"type": "result",
		"subtype": "success",
		"is_error": true,
		"api_error": "no_credential",
		"result": "Not logged in · Please run /login",
		"usage": {"input_tokens": 0, "output_tokens": 0}
	}`
	clErr := parseCLIOutputAndUsage("claude", "claude-sonnet-5-5", claudeNoCredRaw)
	if clErr.Text != "Not logged in · Please run /login" {
		t.Fatalf("expected unwrapped claude no_credential result, got %q", clErr.Text)
	}

	claudeNestedErrRaw := `{
		"type": "error",
		"error": {"message": "invalid api key provided"}
	}`
	clNested := parseCLIOutputAndUsage("claude", "claude-sonnet-5-5", claudeNestedErrRaw)
	if clNested.Text != "invalid api key provided" {
		t.Fatalf("expected unwrapped claude nested error message, got %q", clNested.Text)
	}
}
