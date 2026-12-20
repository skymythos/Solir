package clef

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/supervisor"
)

var canonicalErrI18NKeys = map[string]bool{
	"err.handoff_changed":      true,
	"err.prompt_not_recorded":  true,
	"err.skill_unavailable":    true,
	"err.workspace_changed":    true,
	"err.worktree_unavailable": true,
	"err.worktree_create":      true,
	"err.git_required":         true,
	"err.git_conflict":         true,
	"err.agy_login":            true,
	"err.profile_keychain":     true,
	"err.agy_probe":            true,
	"err.turn_busy":            true,

	"err.unsupported_op":         true,
	"err.paired_device_required": true,
	"err.native_host_required":   true,
	"err.rpc_failed":             true,
	"err.encode":                 true,
	"err.trust_declined":         true,
	"err.invalid_argument":       true,
	"err.not_found":              true,
	"err.failed_precondition":    true,
	"err.aborted":                true,
	"err.unavailable":            true,
	"err.permission_denied":      true,
	"err.conflict":               true,
}

func TestThreadRecoveryErrors(t *testing.T) {
	for detail, want := range map[string]string{
		"workspace changed; review the baseline again":                "err.workspace_changed",
		"worktree unavailable for session test":                       "err.worktree_unavailable",
		"Antigravity profile keychain unavailable.":                   "err.profile_keychain",
		"Antigravity is signed out in this profile.":                  "err.agy_login",
		"check out a local branch with a first commit before editing": "err.git_required",
		"project requires a local Git repository":                     "err.git_required",
		"stop the current execution before sending":                   "err.turn_busy",
	} {
		got := classifyHandlerError(clefpb.ClefOp_CLEF_OP_SESSION_SEND, errors.New(detail))
		if got.GetI18NKey() != want || got.GetCode() != clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION {
			t.Errorf("%s: %v", detail, got)
		}
	}
}

func TestClassifyHandlerErrorMappings(t *testing.T) {
	var badProto clefpb.SendPromptRequest
	protoErr := proto.Unmarshal([]byte{0xff, 0xff, 0xff}, &badProto)
	if protoErr == nil {
		t.Fatal("expected malformed protobuf bytes to fail unmarshal")
	}

	cases := []struct {
		name        string
		op          clefpb.ClefOp
		err         error
		wantCode    clefpb.StatusCode
		wantReason  string
		wantI18NKey string
	}{
		{
			name:        "revision conflict sentinel",
			op:          clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE,
			err:         fmt.Errorf("write failed: %w", projects.ErrRevisionConflict),
			wantCode:    clefpb.StatusCode_STATUS_CODE_ABORTED,
			wantReason:  "REVISION_CONFLICT",
			wantI18NKey: "err.conflict",
		},
		{
			name:        "session loop closed sentinel",
			op:          clefpb.ClefOp_CLEF_OP_SESSION_SEND,
			err:         supervisor.ErrSessionClosed,
			wantCode:    clefpb.StatusCode_STATUS_CODE_UNAVAILABLE,
			wantReason:  "SESSION_CLOSED",
			wantI18NKey: "err.unavailable",
		},
		{
			name:        "nil subsystem unavailable message",
			op:          clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE,
			err:         errors.New("projects manager unavailable"),
			wantCode:    clefpb.StatusCode_STATUS_CODE_UNAVAILABLE,
			wantReason:  "SERVICE_UNAVAILABLE",
			wantI18NKey: "err.unavailable",
		},
		{
			name:        "proto unmarshal invalid argument",
			op:          clefpb.ClefOp_CLEF_OP_SESSION_SEND,
			err:         protoErr,
			wantCode:    clefpb.StatusCode_STATUS_CODE_INVALID_ARGUMENT,
			wantReason:  "INVALID_ARGUMENT",
			wantI18NKey: "err.invalid_argument",
		},
		{
			name:        "missing required field",
			op:          clefpb.ClefOp_CLEF_OP_SESSION_SEND,
			err:         errors.New("prompt is required"),
			wantCode:    clefpb.StatusCode_STATUS_CODE_INVALID_ARGUMENT,
			wantReason:  "INVALID_ARGUMENT",
			wantI18NKey: "err.invalid_argument",
		},
		{
			name:        "fs ErrNotExist",
			op:          clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE,
			err:         fmt.Errorf("open readme: %w", fs.ErrNotExist),
			wantCode:    clefpb.StatusCode_STATUS_CODE_NOT_FOUND,
			wantReason:  "NOT_FOUND",
			wantI18NKey: "err.not_found",
		},
		{
			name:        "session not found message",
			op:          clefpb.ClefOp_CLEF_OP_SESSION_FORK,
			err:         errors.New(`session "sess-404" not found`),
			wantCode:    clefpb.StatusCode_STATUS_CODE_NOT_FOUND,
			wantReason:  "NOT_FOUND",
			wantI18NKey: "err.not_found",
		},
		{
			name:        "discovery permission not granted",
			op:          clefpb.ClefOp_CLEF_OP_TOOLS_SCAN,
			err:         errors.New("host discovery permission has not been granted yet"),
			wantCode:    clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION,
			wantReason:  "FAILED_PRECONDITION",
			wantI18NKey: "err.failed_precondition",
		},
		{
			name:        "protected path denied",
			op:          clefpb.ClefOp_CLEF_OP_SANDBOX_GRANT_PATH,
			err:         errors.New("protected path cannot be granted (matched /.ssh)"),
			wantCode:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
			wantReason:  "PROTECTED_PATH_DENIED",
			wantI18NKey: "err.permission_denied",
		},
		{
			name:        "approval rejected",
			op:          clefpb.ClefOp_CLEF_OP_TOOLS_INSTALL,
			err:         errors.New("tool install approval rejected"),
			wantCode:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
			wantReason:  "TRUST_DECLINED",
			wantI18NKey: "err.trust_declined",
		},
		{
			name:        "context deadline exceeded",
			op:          clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES,
			err:         context.DeadlineExceeded,
			wantCode:    clefpb.StatusCode_STATUS_CODE_DEADLINE_EXCEEDED,
			wantReason:  "DEADLINE_EXCEEDED",
			wantI18NKey: "err.unavailable",
		},
		{
			name:        "wrapped RemoteRPCError preserves fields",
			op:          clefpb.ClefOp_CLEF_OP_TOOLS_INSTALL,
			err:         fmt.Errorf("install rejected: %w", &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, Reason: "TRUST_DECLINED", Domain: DomainClef, I18NKey: "err.trust_declined", Detail: "declined on client"}),
			wantCode:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
			wantReason:  "TRUST_DECLINED",
			wantI18NKey: "err.trust_declined",
		},
		{
			name:        "unknown internal error fallback",
			op:          clefpb.ClefOp_CLEF_OP_SESSION_CREATE,
			err:         errors.New("unexpected disk glitch"),
			wantCode:    clefpb.StatusCode_STATUS_CODE_INTERNAL,
			wantReason:  "RPC_FAILED",
			wantI18NKey: "err.rpc_failed",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := classifyHandlerError(tc.op, tc.err)
			if got.GetCode() != tc.wantCode {
				t.Fatalf("code: got %v, want %v", got.GetCode(), tc.wantCode)
			}
			if got.GetReason() != tc.wantReason {
				t.Fatalf("reason: got %q, want %q", got.GetReason(), tc.wantReason)
			}
			if got.GetDomain() != DomainClef {
				t.Fatalf("domain: got %q, want %q", got.GetDomain(), DomainClef)
			}
			if got.GetI18NKey() != tc.wantI18NKey {
				t.Fatalf("i18nKey: got %q, want %q", got.GetI18NKey(), tc.wantI18NKey)
			}
			if !canonicalErrI18NKeys[got.GetI18NKey()] {
				t.Fatalf("i18nKey %q is not in canonical codes.json keyset", got.GetI18NKey())
			}
			if got.GetMetadata()["op"] != tc.op.String() {
				t.Fatalf("metadata[op]: got %q, want %q", got.GetMetadata()["op"], tc.op.String())
			}
			if got.GetDetail() == "" {
				t.Fatal("expected non-empty Detail")
			}
		})
	}
}

func TestSecretScrubberScrubsMapKeysAndValuesWithoutMutatingOriginal(t *testing.T) {
	const secretA = "sk-secret-alpha-11111"
	const secretB = "sk-secret-bravo-22222"

	scrubber := NewSecretScrubber()
	scrubber.SetSecrets([]string{secretA, secretB})

	orig := &clefpb.RpcResponse{
		ReqId: "req-map-scrub",
		Ok:    false,
		Error: &clefpb.RpcError{
			Code:    clefpb.StatusCode_STATUS_CODE_INTERNAL,
			Reason:  "RPC_FAILED",
			Domain:  DomainClef,
			I18NKey: "err.rpc_failed",
			Detail:  "failed: " + secretA,
			Metadata: map[string]string{
				"key-only-" + secretA:          "clean-value",
				"val-only":                     "token=" + secretB,
				"both-" + secretA + "-segment": "val-" + secretB,
				"clean-key":                    "clean-val",
			},
		},
	}

	scrubbedMsg := scrubber.ScrubProto(orig)
	scrubbed, ok := scrubbedMsg.(*clefpb.RpcResponse)
	if !ok {
		t.Fatalf("expected *clefpb.RpcResponse, got %T", scrubbedMsg)
	}

	// Original must remain untouched (ScrubProto deep-clones).
	if !strings.Contains(orig.GetError().GetDetail(), secretA) {
		t.Fatal("ScrubProto mutated original message Detail")
	}
	if _, exists := orig.GetError().GetMetadata()["key-only-"+secretA]; !exists {
		t.Fatal("ScrubProto mutated original message Metadata")
	}

	// Scrubbed copy must contain zero secret occurrences in Detail or any Metadata key/value.
	errPB := scrubbed.GetError()
	if errPB.GetDetail() != "failed: [REDACTED]" {
		t.Fatalf("unexpected scrubbed Detail: %q", errPB.GetDetail())
	}
	meta := errPB.GetMetadata()
	wantMeta := map[string]string{
		"key-only-[REDACTED]":     "clean-value",
		"val-only":                "token=[REDACTED]",
		"both-[REDACTED]-segment": "val-[REDACTED]",
		"clean-key":               "clean-val",
	}
	if len(meta) != len(wantMeta) {
		t.Fatalf("unexpected scrubbed metadata len: got %v, want %v", meta, wantMeta)
	}
	for k, wantV := range wantMeta {
		if gotV, exists := meta[k]; !exists || gotV != wantV {
			t.Fatalf("metadata[%q]: got (%q, %v), want %q", k, gotV, exists, wantV)
		}
	}
}
