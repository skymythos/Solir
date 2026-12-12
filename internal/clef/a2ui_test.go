package clef

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func sampleValidA2uiNDJSON() string {
	return strings.Join([]string{
		`{"version":"1.0","createSurface":{"surfaceId":"surf-1","catalogId":"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json","components":[{"id":"root","component":"Column","children":["nameField","submitBtn"]},{"id":"nameField","component":"TextField","label":"Name","value":{"@path":"/user/name"}},{"id":"submitBtn","component":"Button","child":"submitText","action":{"event":{"name":"confirm","context":{"name":{"@path":"/user/name"}}}}},{"id":"submitText","component":"Text","text":"Confirm"}],"dataModel":{"user":{"name":"Ada"}}}}`,
		`{"version":"1.0","updateDataModel":{"surfaceId":"surf-1","path":"/user/role","value":"engineer"}}`,
	}, "\n")
}

func TestParseA2uiNDJSONValidation(t *testing.T) {
	parsed, err := parseA2uiNDJSON(sampleValidA2uiNDJSON())
	if err != nil {
		t.Fatalf("expected valid A2UI v1.0 NDJSON, got %v", err)
	}
	if parsed.SurfaceID != "surf-1" || parsed.CatalogID != A2UIBasicCatalogID || parsed.ProtocolVersion != "1.0" {
		t.Fatalf("unexpected parsed metadata: %+v", parsed)
	}

	arrRaw := fmt.Sprintf("[%s]", strings.ReplaceAll(sampleValidA2uiNDJSON(), "\n", ","))
	if _, err := parseA2uiNDJSON(arrRaw); err != nil {
		t.Fatalf("expected valid A2UI v1.0 array payload, got %v", err)
	}

	invalidCases := []struct {
		name string
		raw  string
	}{
		{"v0.8 rejected", `{"version":"0.8","createSurface":{"surfaceId":"s1"}}`},
		{"missing createSurface", `{"version":"1.0","updateDataModel":{"surfaceId":"s1","path":"/a","value":1}}`},
		{"unknown catalog", `{"version":"1.0","createSurface":{"surfaceId":"s1","catalogId":"https://evil.example/cat.json"}}`},
		{"unknown component", `{"version":"1.0","createSurface":{"surfaceId":"s1","components":[{"id":"root","component":"ScriptTag"}]}}`},
		{"obscured textfield blocked", `{"version":"1.0","createSurface":{"surfaceId":"s1","components":[{"id":"root","component":"TextField","variant":"obscured"}]}}`},
	}
	for _, tc := range invalidCases {
		if _, err := parseA2uiNDJSON(tc.raw); err == nil {
			t.Fatalf("expected error for case %s", tc.name)
		}
	}
}

func TestParseA2uiNDJSONComponentCap(t *testing.T) {
	comps := make([]map[string]any, 0, maxA2UIComponents+1)
	for i := range maxA2UIComponents + 1 {
		comps = append(comps, map[string]any{"id": fmt.Sprintf("c-%d", i), "component": "Text", "text": "x"})
	}
	msg := map[string]any{
		"version": "1.0",
		"createSurface": map[string]any{
			"surfaceId":  "s-cap",
			"components": comps,
		},
	}
	raw, err := json.Marshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := parseA2uiNDJSON(string(raw)); err == nil {
		t.Fatal("expected component cap error")
	}
}

func TestExtractA2uiFromCLIOutputAndUniversalPrompts(t *testing.T) {
	mixed := strings.Join([]string{
		"Here is your form:",
		"",
		"```a2ui",
		sampleValidA2uiNDJSON(),
		"```",
		"",
		"```a2ui-jsonl",
		`{"version":"0.8","broken":true}`,
		"```",
		"Done.",
	}, "\n")
	extracted := extractA2uiFromCLIOutput(mixed)
	if len(extracted.Surfaces) != 1 {
		t.Fatalf("expected 1 valid surface extracted, got %d", len(extracted.Surfaces))
	}
	if !strings.Contains(extracted.Prose, "Here is your form:") || !strings.Contains(extracted.Prose, `{"version":"0.8","broken":true}`) {
		t.Fatalf("expected prose and invalid fence preserved, got %q", extracted.Prose)
	}
	if strings.Contains(extracted.Prose, `"surf-1"`) {
		t.Fatalf("expected valid A2UI fence stripped from prose, got %q", extracted.Prose)
	}

	env := newTestGatewayEnv(t, t.TempDir(), t.TempDir())
	sysPrompt, _, _ := env.gw.resolveMountedRunContext([]string{"a2ui"}, nil, nil)
	if !strings.Contains(sysPrompt, "Solir A2UI v1.0 Interactive Surface Output:") {
		t.Fatalf("expected builtin a2ui skill prompt without discovery grant, got %q", sysPrompt)
	}
	codexPrompt := prependNonClaudePromptContext("codex", "user task", "", appendBuiltinA2UISkillPrompt(""))
	if !strings.Contains(codexPrompt, "Solir A2UI v1.0 Interactive Surface Output:") || !strings.Contains(codexPrompt, "user task") {
		t.Fatalf("expected codex prompt to include A2UI instructions, got %q", codexPrompt)
	}
	claudePrompt := prependNonClaudePromptContext("claude", "user task", "coord", "skill")
	if claudePrompt != "user task" {
		t.Fatalf("expected claude prompt unchanged, got %q", claudePrompt)
	}
}

func TestA2uiActionLifecycleScrubbingDedupAndLargeSurfaceOffload(t *testing.T) {
	env := newTestGatewayEnv(t, t.TempDir(), t.TempDir())
	env.gw.ApplyHostSecrets(map[string]string{"SECRET_TOKEN": "sk-super-secret-token-99999"}, nil)

	var mu sync.Mutex
	var seenPrompts []string
	actionTurnDone := make(chan struct{}, 2)

	env.gw.toolExecHook = func(_ context.Context, _ string, _ string, _ string, prompt string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		mu.Lock()
		seenPrompts = append(seenPrompts, prompt)
		callCount := len(seenPrompts)
		mu.Unlock()
		if callCount == 1 {
			return parsedCLIOutput{
				Text: "Intro line\n\n```a2ui\n" + sampleValidA2uiNDJSON() + "\n```",
			}, nil
		}
		select {
		case actionTurnDone <- struct{}{}:
		default:
		}
		return parsedCLIOutput{Text: "Action handled"}, nil
	}

	conn := dialPipePeer(t, env.gw, PeerContext{
		Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
		Transport: "unix-socket",
	})
	sessRes := callPipeRPC(t, conn, "s-create", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:  "A2UI Session",
		ToolId: "codex",
	})
	if !sessRes.GetOk() {
		t.Fatalf("session create failed: %+v", sessRes.GetError())
	}
	var sess clefpb.Session
	if err := proto.Unmarshal(sessRes.GetPayload(), &sess); err != nil {
		t.Fatal(err)
	}

	if err := env.gw.cfg.Loop.Submit(context.Background(), sess.GetId(), func(runCtx context.Context) error {
		return env.gw.executeAgentTurn(runCtx, nil, sess.GetId(), "run-a2ui-1", "codex", "show form", &clefpb.SendPromptRequest{
			SessionId: sess.GetId(),
			ToolId:    "codex",
			Prompt:    "show form",
		})
	}); err != nil {
		t.Fatal(err)
	}

	blocksRes := callPipeRPC(t, conn, "load-1", clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: sess.GetId(),
		Limit:     20,
	})
	var loaded clefpb.LoadSessionBlocksResponse
	if err := proto.Unmarshal(blocksRes.GetPayload(), &loaded); err != nil {
		t.Fatal(err)
	}
	var a2uiBlockID string
	for _, b := range loaded.GetBlocks() {
		if b.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_A2UI {
			a2uiBlockID = b.GetId()
			if b.GetMeta().GetSurfaceId() != "surf-1" {
				t.Fatalf("unexpected surface meta: %+v", b.GetMeta())
			}
		}
	}
	if a2uiBlockID == "" {
		t.Fatalf("expected persisted A2UI block in session, got %+v", loaded.GetBlocks())
	}

	badRes := callPipeRPC(t, conn, "bad-surf", clefpb.ClefOp_CLEF_OP_SESSION_A2UI_ACTION, &clefpb.SessionA2UiActionRequest{
		SessionId:         sess.GetId(),
		BlockId:           a2uiBlockID,
		SurfaceId:         "wrong-surface",
		SourceComponentId: "submitBtn",
		ActionName:        "confirm",
		ContextJson:       "{}",
	})
	if badRes.GetOk() {
		t.Fatal("expected mismatched surface_id to fail")
	}

	actionReq := &clefpb.SessionA2UiActionRequest{
		SessionId:         sess.GetId(),
		BlockId:           a2uiBlockID,
		SurfaceId:         "surf-1",
		SourceComponentId: "submitBtn",
		ActionName:        "confirm",
		ContextJson:       `{"token":"sk-super-secret-token-99999","name":"Ada"}`,
		IdempotencyKey:    "idem-a2ui-1",
	}
	actRes := callPipeRPC(t, conn, "act-1", clefpb.ClefOp_CLEF_OP_SESSION_A2UI_ACTION, actionReq)
	if !actRes.GetOk() {
		t.Fatalf("expected a2ui action to succeed, got %+v", actRes.GetError())
	}
	<-actionTurnDone

	dupRes := callPipeRPC(t, conn, "act-dup", clefpb.ClefOp_CLEF_OP_SESSION_A2UI_ACTION, actionReq)
	if !dupRes.GetOk() {
		t.Fatalf("expected duplicate idempotent action to succeed, got %+v", dupRes.GetError())
	}
	var dupBody clefpb.SessionA2UiActionResponse
	if err := proto.Unmarshal(dupRes.GetPayload(), &dupBody); err != nil {
		t.Fatal(err)
	}
	if dupBody.GetRunId() != "" {
		t.Fatalf("expected duplicate idempotency key to avoid launching new run, got %q", dupBody.GetRunId())
	}

	mu.Lock()
	lastPrompt := seenPrompts[len(seenPrompts)-1]
	promptCount := len(seenPrompts)
	mu.Unlock()
	if promptCount != 2 {
		t.Fatalf("expected exactly 2 runs (initial + 1 deduplicated action), got %d", promptCount)
	}
	if strings.Contains(lastPrompt, "sk-super-secret-token-99999") || !strings.Contains(lastPrompt, "[REDACTED]") {
		t.Fatalf("expected secret scrubbed from action prompt, got %q", lastPrompt)
	}

	largeText := strings.Repeat("x", sessionlog.MaxInlinePayloadBytes+1024)
	largeNDJSON := fmt.Sprintf(
		`{"version":"1.0","createSurface":{"surfaceId":"surf-big","catalogId":%q,"components":[{"id":"root","component":"Text","text":%q}]}}`,
		A2UIBasicCatalogID,
		largeText,
	)
	bigParsed, err := parseA2uiNDJSON(largeNDJSON)
	if err != nil {
		t.Fatal(err)
	}
	env.gw.emitA2uiSurfaceBlocks(sess.GetId(), "run-big", "codex", []parsedA2uiSurface{bigParsed})
	afterRes := callPipeRPC(t, conn, "load-2", clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: sess.GetId(),
		Limit:     20,
	})
	var loadedAfter clefpb.LoadSessionBlocksResponse
	if err := proto.Unmarshal(afterRes.GetPayload(), &loadedAfter); err != nil {
		t.Fatal(err)
	}
	foundBig := false
	for _, b := range loadedAfter.GetBlocks() {
		if b.GetMeta().GetSurfaceId() == "surf-big" {
			foundBig = true
			if b.GetContent() != "" || !strings.HasPrefix(b.GetMeta().GetAttachmentUri(), "solir://attachments/") {
				t.Fatalf("expected >64KB A2UI surface offloaded per INV-08, got contentLen=%d uri=%q", len(b.GetContent()), b.GetMeta().GetAttachmentUri())
			}
		}
	}
	if !foundBig {
		t.Fatal("expected large offloaded A2UI block in session blocks")
	}

	coordRes, err := env.gw.coordRenderA2uiSurface(sess.GetId(), json.RawMessage(fmt.Sprintf(`{"ndjson":%q}`, sampleValidA2uiNDJSON())))
	if err != nil || !strings.Contains(coordRes.Content[0].Text, "surf-1") {
		t.Fatalf("expected coordRenderA2uiSurface success, got res=%+v err=%v", coordRes, err)
	}
}
