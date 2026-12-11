package clef

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestBuildToolPromptArgsAgyAddsDeduplicatedDirs(t *testing.T) {
	args := buildToolPromptArgs(
		"agy",
		"inspect image",
		"gemini-4-neon",
		"high",
		[]string{
			"/tmp/uploads/sess-1/a.png",
			"/tmp/uploads/sess-1/b.png",
			"/tmp/uploads/sess-2/c.png",
		},
	)
	want := []string{
		"--output-format", "json",
		"--model", "gemini-4-neon-high",
		"--add-dir", "/tmp/uploads/sess-1",
		"--add-dir", "/tmp/uploads/sess-2",
		"-p", "inspect image",
	}
	if !slices.Equal(args, want) {
		t.Fatalf("buildToolPromptArgs mismatch:\ngot:  %v\nwant: %v", args, want)
	}
}

func TestAppendAttachmentReadGrantsFiltersProtectedAndSandboxPaths(t *testing.T) {
	userHome := "/Users/alice"
	layoutRoot := "/Users/alice/Library/Application Support/Solir/sandbox"
	base := []sandbox.PathGrant{{Path: "/tmp/workspace", Access: sandbox.AccessReadWrite, Scope: sandbox.ScopeProject}}
	got := appendAttachmentReadGrants(base, []string{
		layoutRoot + "/sessions/s1/artifacts/uploads/1.png",
		userHome + "/.ssh/id_ed25519",
		"/tmp/ext-uploads/a.png",
		"/tmp/ext-uploads/b.png",
	}, layoutRoot, userHome)

	if len(got) != 2 {
		t.Fatalf("expected 2 grants (base + deduplicated external dir), got %+v", got)
	}
	if got[1].Path != "/tmp/ext-uploads" || got[1].Access != sandbox.AccessReadOnly || got[1].Scope != sandbox.ScopeOnce {
		t.Fatalf("unexpected external attachment grant: %+v", got[1])
	}
}

func TestOpSessionUploadAttachmentStoresInsideSandboxSessionDir(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}
	customRoot := filepath.Join(t.TempDir(), "sandbox-root")
	if _, err := policy.MoveRoot(customRoot); err != nil {
		t.Fatalf("MoveRoot: %v", err)
	}
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatalf("sessionlog.Open: %v", err)
	}
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatalf("auth.Open: %v", err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Auth:      authMgr,
		Bus:       bus.NewEventBus(16),
		Sessions:  sessions,
		Policy:    policy,
	})
	if err != nil {
		t.Fatalf("NewGateway: %v", err)
	}
	defer func() { _ = gw.Close() }()

	payload, err := proto.Marshal(&clefpb.UploadAttachmentRequest{
		SessionId: "sess-attach-1",
		Filename:  "shot.png",
		Content:   []byte("png-bytes"),
	})
	if err != nil {
		t.Fatalf("proto.Marshal: %v", err)
	}
	msg, err := gw.opSessionUploadAttachment(context.Background(), nil, &clefpb.RpcRequest{
		ReqId:   "req-1",
		Op:      clefpb.ClefOp_CLEF_OP_SESSION_UPLOAD_ATTACHMENT,
		Payload: payload,
	})
	if err != nil {
		t.Fatalf("opSessionUploadAttachment: %v", err)
	}
	res := msg.(*clefpb.UploadAttachmentResponse)
	if !strings.HasPrefix(res.GetPath(), "solir://attachments/sess-attach-1/") {
		t.Fatalf("expected canonical solir://attachments URI, got %q", res.GetPath())
	}
	layout, err := policy.Layout()
	if err != nil {
		t.Fatalf("policy.Layout: %v", err)
	}
	resolved, err := gw.resolveValidatedAttachments("sess-attach-1", []string{res.GetPath()}, layout)
	if err != nil {
		t.Fatalf("resolveValidatedAttachments: %v", err)
	}
	wantPrefix := filepath.Join(customRoot, "sessions", "sess-attach-1", "artifacts") + string(filepath.Separator)
	if len(resolved) != 1 || !strings.HasPrefix(resolved[0], wantPrefix) {
		t.Fatalf("expected materialized attachment under %q, got %v", wantPrefix, resolved)
	}
}
