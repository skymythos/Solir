package clef

import (
	"errors"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
)

func TestDecisionLocalVisibility(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	decisionTestProvider(t, g, env.clientPipe)
	decisionTestSave(t, env.clientPipe, "policy", decisionTestPolicy("", models.ThreadRouting, models.Shadow, 0))
	key := MaasSecretKey(continuityProviderID)
	if _, ok := g.secrets.Get(" " + key + " "); ok || g.RuntimeSecrets()[key] != "" || g.resolveMaasAPIKey(continuityProviderID) != "" {
		t.Fatal("a decision credential was exposed to a relay, environment or CLI")
	}
	if g.secrets.ProviderKey(continuityProviderID) != continuityProviderKey || strings.Contains(g.scrubber.ScrubString(continuityProviderKey), continuityProviderKey) {
		t.Fatal("the dedicated credential or its redaction was lost")
	}
	g.decisions.Record(models.Evidence{Request: g.decisionFor(env.project.Id, models.ThreadRouting)})
	remote := &peerConn{peer: PeerContext{Transport: "iroh-p2p", DevicePubKeyHex: "paired"}}
	if _, err := g.opMaasDecisionPolicy(t.Context(), remote, &clefpb.RpcRequest{}); err == nil {
		t.Fatal("nonlocal peer could save a decision policy")
	}
	if _, _, _, allowed := AuthorizeOp(remote.peer, decisionOp); allowed {
		t.Fatal("decision configuration was not limited to local IPC")
	}
	snap, err := g.bootstrapForPeer(remote, snapshotSessions)
	if err != nil || snap.Maas.DecisionRevision != 0 || len(snap.Maas.DecisionPolicies)+len(snap.Maas.DecisionStats)+len(snap.Maas.Providers) != 0 {
		t.Fatal("remote bootstrap included private settings")
	}
	local := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	snap, err = g.bootstrapForPeer(local, snapshotSessions)
	if err != nil || len(snap.Maas.Providers) != 1 || len(snap.Maas.DecisionPolicies) != 1 || len(snap.Maas.DecisionStats) != 1 || snap.Maas.Providers[0].ApiKeyPreview != "" {
		t.Fatal("local bootstrap does not reflect the policy")
	}
}

func TestDecisionConcurrentSave(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	decisionTestProvider(t, g, env.clientPipe)
	ready, results := make(chan struct{}), make(chan error, 2)
	for _, mode := range []string{models.Active, models.Shadow} {
		payload, err := proto.Marshal(decisionTestPolicy("", models.ThreadRouting, mode, 0))
		if err != nil {
			t.Fatal(err)
		}
		peer, _ := approvalDesktop(t)
		go func() {
			<-ready
			_, err := g.opMaasDecisionPolicy(t.Context(), &peerConn{peer: peer}, &clefpb.RpcRequest{Payload: payload})
			results <- err
		}()
	}
	close(ready)
	first, second := <-results, <-results
	var stale *RemoteRPCError
	if (first == nil) == (second == nil) || !errors.As(errors.Join(first, second), &stale) || stale.Reason != "DECISION_REVISION_CHANGED" {
		t.Fatalf("expected exactly one stale writer, got %v, %v", first, second)
	}
	snap := g.maasStatePB()
	if snap.DecisionRevision != 1 || len(snap.DecisionPolicies) != 1 || len(snap.DecisionPolicies[0].Routes) != 1 {
		t.Fatal("concurrent mutation changed more than one policy")
	}
}

func TestDecisionRestoredIdentity(t *testing.T) {
	for _, p := range []*maas.MaasProvider{
		{ID: " " + continuityProviderID, BaseURL: continuityProviderURL, ConnectorType: models.DecisionConnector},
		{ID: continuityProviderID, BaseURL: "https://api.openai.com", ConnectorType: models.DecisionConnector},
		{ID: continuityProviderID, BaseURL: continuityProviderURL, ConnectorType: "generic"},
		{ID: "maas-not-dedicated", BaseURL: continuityProviderURL, ConnectorType: models.DecisionConnector},
	} {
		g := &Gateway{maasProviders: make(map[string]*maas.MaasProvider)}
		if g.maasProviders.Restore([]*maas.MaasProvider{p}, nil, nil) == nil || len(g.maasProviders) > 0 {
			t.Fatal("invalid provider identity restored")
		}
	}
}
