package clef

import (
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestConversationWorkbenchAuthority(t *testing.T) {
	local := recoveryPeer().peer
	agent := local
	agent.Principal.Kind = "agent"
	paired := local
	paired.Transport = "iroh-p2p"
	paired.DevicePubKeyHex = "paired-test-device"
	for _, op := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_SESSION_SELECT_RESPONSE,
		clefpb.ClefOp_CLEF_OP_SESSION_NOTES,
		clefpb.ClefOp_CLEF_OP_SESSION_GOAL,
		clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_RECOVER,
		clefpb.ClefOp_CLEF_OP_SESSION_PROCESSES,
		clefpb.ClefOp_CLEF_OP_GITHUB_PR_REVIEW,
	} {
		if _, _, _, ok := AuthorizeOp(paired, op); ok || threadOperationEnabled(paired, op) {
			t.Fatalf("paired peer accepted for %v", op)
		}
		if !threadOperationEnabled(local, op) || threadOperationEnabled(agent, op) {
			t.Fatalf("incorrect principal boundary for %v", op)
		}
	}
	if threadOperationEnabled(local, clefpb.ClefOp_CLEF_OP_GITHUB_PR_CREATE) {
		t.Fatal("review permission allowed pull request creation")
	}
}
