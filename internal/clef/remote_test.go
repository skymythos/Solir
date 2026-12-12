package clef

import (
	"os"
	"path/filepath"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestStageDRemoteSshCrudAndStrictKnownHosts(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	knownHosts := filepath.Join(userHome, "known_hosts")
	if err := os.WriteFile(knownHosts, []byte("build.internal ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_REMOTE_SSH_UPSERT, &clefpb.SshHostUpsertRequest{
		Host: &clefpb.SshHostProfile{
			Name:             "Insecure Host",
			Host:             "build.internal",
			Username:         "dev",
			StrictKnownHosts: false,
		},
	}); err == nil {
		t.Fatalf("expected strict_known_hosts=false to be rejected")
	}

	upsertMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_REMOTE_SSH_UPSERT, &clefpb.SshHostUpsertRequest{
		Host: &clefpb.SshHostProfile{
			Id:               "ssh-build",
			Name:             "Build Box",
			Host:             "build.internal",
			Port:             2222,
			Username:         "dev",
			FidoResidentAuth: true,
			StrictKnownHosts: true,
			KnownHostsPath:   knownHosts,
			RemoteSocketPath: ".solir/run/solird.sock",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	saved := upsertMsg.(*clefpb.SshHostProfile)
	if !saved.GetFidoResidentAuth() || !saved.GetStrictKnownHosts() || saved.GetPort() != 2222 {
		t.Fatalf("unexpected saved ssh profile: %+v", saved)
	}

	listMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_REMOTE_SSH_LIST, &clefpb.SshHostsListRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if len(listMsg.(*clefpb.SshHostsListResponse).GetHosts()) != 1 {
		t.Fatalf("expected 1 ssh host listed")
	}

	delMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_REMOTE_SSH_DELETE, &clefpb.SshHostDeleteRequest{
		HostId: "ssh-build",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !delMsg.(*clefpb.SshHostDeleteResponse).GetDeleted() {
		t.Fatalf("expected ssh-build deleted")
	}
}

func TestStageDCrossDeviceAttentionAck(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	ackMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_ATTENTION_ACK, &clefpb.AttentionAckRequest{
		SessionId:      "sess-42",
		SourceDeviceId: "mac-primary",
	})
	if err != nil {
		t.Fatal(err)
	}
	ack := ackMsg.(*clefpb.AttentionAckResponse)
	if ack.GetSessionId() != "sess-42" || ack.GetDismissedAtUnixMs() <= 0 {
		t.Fatalf("unexpected attention ack response: %+v", ack)
	}
}
