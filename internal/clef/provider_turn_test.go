package clef

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
)

const providerTestCLI = `#!/bin/sh
set -eu
if [ "${1:-}" = "--version" ]; then
  echo "1.0.0"
  exit
fi
model='fixture'
case "${0##*/} $*" in
  "qwen --acp"|"grok agent stdio") ;;
  "dsh --profile acp --patch "*)
    test "$4" = "$SOLIR_EPHEMERAL_RUN_DIR/maas-patch.yml"
    test -r "$4"
    test "$DSH_HOME" = "$HOME/maas-homes/test/dsh"
    test "$SOLIR_MAAS_API_KEY" = "fixture-key"
    test -z "${DEEPSEEK_API_KEY:-}"
    model='[\"deepseek-official\",\"fixture\"]' ;;
  *) exit 41 ;;
esac
options='[{"id":"model","category":"model","type":"select","currentValue":"'$model'","options":[{"value":"'$model'"}]}]'
while IFS= read -r line; do
  prefix=${line#*'"id":'}
  id=${prefix%%,*}
  case "$line" in
    *'"method":"initialize"'*) result='{"protocolVersion":1,"agentCapabilities":{"sessionCapabilities":{"resume":{},"close":{}}}}' ;;
    *'"method":"session/new"'*) phase=initial; result='{"sessionId":"scoped","configOptions":'$options'}' ;;
    *'"method":"session/resume"'*)
      phase=resumed
      resumed=$options
      if [ "${0##*/}" = "dsh" ]; then
        phase=needs_model
        resumed='[{"id":"model","category":"model","type":"select","currentValue":"[\"deepseek-official\",\"stale\"]","options":[{"value":"'$model'"}]}]'
      fi
      result='{"configOptions":'$resumed'}' ;;
    *'"method":"session/set_config_option"'*)
      test "$phase" = needs_model
      case "$line" in
        *'"value":"'"$model"'"'*) phase=resumed; result='{"configOptions":'$options'}' ;;
        *) exit 45 ;;
      esac ;;
    *'"method":"session/prompt"'*)
      case "$phase $line" in
        *wire_second*wire_first*|*wire_first*wire_second*) exit 42 ;;
        initial*wire_first*|resumed*wire_second*) ;;
        *) exit 44 ;;
      esac
      echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"scoped","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"accepted"}}}}'
      result='{"stopReason":"end_turn","usage":{"inputTokens":12,"outputTokens":3}}' ;;
    *'"method":"session/close"'*) result='{}' ;;
    *) exit 43 ;;
  esac
  printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$id" "$result"
done
`

func TestProviderGatewayTurn(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	for _, id := range []string{"qwen", "grok", "dsh"} {
		t.Run(id, func(t *testing.T) {
			env := newTestGatewayEnv(t, t.TempDir(), t.TempDir())
			g := env.gw
			bin := filepath.Join(t.TempDir(), id)
			if err := os.WriteFile(bin, []byte(providerTestCLI), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := g.cfg.Tools.SetCustomPath(id, bin); err != nil {
				t.Fatal(err)
			}
			if id == "dsh" {
				installTestDSHRoute(g)
			}
			s, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: id})
			if err != nil {
				t.Fatal(err)
			}
			for _, prompt := range []string{"wire_first", "wire_second"} {
				checkProviderTurn(t, g, s, prompt)
				g.adapters.DropSession(s.Id)
			}
			if g.sessionSnapshot(s.Id).GetAgentCapabilities() != nil {
				t.Fatal("detached session published stale options")
			}
		})
	}
}

func installTestDSHRoute(g *Gateway) {
	g.ApplyHostSecrets(map[string]string{MaasSecretKey("test"): "fixture-key"}, nil)
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	g.maasRouting["dsh"] = maas.CLIRoutingConfig{Mode: "maas", ProviderID: "test", DefaultModel: "fixture"}
	g.maasProviders["test"] = &maas.MaasProvider{
		ID: "test", Enabled: true, RootURL: "https://gateway.example", V1URL: "https://gateway.example/v1",
		Models: []maas.MaasModel{{ID: "fixture"}}, CLIAssignments: map[string][]string{"dsh": {"fixture"}},
	}
}

func checkProviderTurn(t *testing.T, g *Gateway, s *clefpb.Session, prompt string) {
	t.Helper()
	req := &clefpb.SendPromptRequest{SessionId: s.Id, ToolId: s.ToolId, Model: "auto", WorkspaceMode: "discuss", Prompt: prompt}
	if _, err := g.sendSessionPrompt(t.Context(), nil, req, prompt); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	run := g.runSnapshot(s.Id)
	if run.GetStatus() != "done" {
		events, err := g.cfg.Sessions.Replay(s.Id, 0)
		t.Fatalf("turn failed: %v, %v, %v", run, events, err)
	}
	h := g.cfg.Sessions.History(s.Id)
	ref := h.Successful.Native
	if ref == nil || ref.ThreadID != "scoped" || ref.Account == "" || strings.Contains(ref.Account, "fixture-key") || ref.TurnID != run.GetRunId() {
		t.Fatalf("uncommitted or invalid receipt: %+v", ref)
	}
	options := g.sessionSnapshot(s.Id).GetAgentCapabilities()
	if options.GetCurrentModel() != "fixture" || len(options.GetModels()) != 1 || options.GetModels()[0] != "fixture" {
		t.Fatalf("negotiation did not reach session: %v", options)
	}
}
