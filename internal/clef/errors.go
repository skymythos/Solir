package clef

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/supervisor"
)

// DomainClef is the canonical AIP-193 error domain for Solir Clef RPC errors.
const DomainClef = "clef.solir.ai"

// RemoteRPCError wraps a structured Option C RpcError received from a remote peer
// over reverse RPC so callers can inspect StatusCode, Reason, Domain, I18NKey,
// Detail, Metadata, and RetryAfterMs without flattening to a plain string.
type RemoteRPCError struct {
	Code         clefpb.StatusCode
	Reason       string
	Domain       string
	I18NKey      string
	Detail       string
	Metadata     map[string]string
	RetryAfterMs int64
}

// Error formats the structured RPC error preserving status code, reason, and detail.
func (e *RemoteRPCError) Error() string {
	if e == nil {
		return ""
	}
	codeStr := e.Code.String()
	switch {
	case e.Reason != "" && e.Detail != "":
		return fmt.Sprintf("%s (%s): %s", codeStr, e.Reason, e.Detail)
	case e.Detail != "":
		return fmt.Sprintf("%s: %s", codeStr, e.Detail)
	case e.Reason != "":
		return fmt.Sprintf("%s (%s)", codeStr, e.Reason)
	default:
		return codeStr
	}
}

func newRemoteRPCError(pbErr *clefpb.RpcError) *RemoteRPCError {
	if pbErr == nil {
		return &RemoteRPCError{
			Code:    clefpb.StatusCode_STATUS_CODE_UNKNOWN,
			Reason:  "RPC_FAILED",
			Domain:  DomainClef,
			I18NKey: "err.rpc_failed",
			Detail:  "remote rpc failed without error payload",
		}
	}
	code := pbErr.GetCode()
	if code == clefpb.StatusCode_STATUS_CODE_OK {
		code = clefpb.StatusCode_STATUS_CODE_UNKNOWN
	}
	domain := pbErr.GetDomain()
	if domain == "" {
		domain = DomainClef
	}
	return &RemoteRPCError{
		Code:         code,
		Reason:       pbErr.GetReason(),
		Domain:       domain,
		I18NKey:      pbErr.GetI18NKey(),
		Detail:       pbErr.GetDetail(),
		Metadata:     cloneStringMap(pbErr.GetMetadata()),
		RetryAfterMs: pbErr.GetRetryAfterMs(),
	}
}

type errorSpec struct {
	code    clefpb.StatusCode
	reason  string
	i18nKey string
}

type sentinelRule struct {
	target error
	spec   errorSpec
}

type messageRule struct {
	substrings []string
	spec       errorSpec
}

var sentinelRules = []sentinelRule{
	{
		target: projects.ErrRevisionConflict,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_ABORTED,
			reason:  "REVISION_CONFLICT",
			i18nKey: "err.conflict",
		},
	},
	{
		target: supervisor.ErrSessionClosed,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_UNAVAILABLE,
			reason:  "SESSION_CLOSED",
			i18nKey: "err.unavailable",
		},
	},
	{
		target: sandbox.ErrPTYNotFound,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_NOT_FOUND,
			reason:  "PTY_NOT_FOUND",
			i18nKey: "err.not_found",
		},
	},
	{
		target: sandbox.ErrPTYAlreadyExists,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_ALREADY_EXISTS,
			reason:  "PTY_ALREADY_EXISTS",
			i18nKey: "err.conflict",
		},
	},
	{
		target: sandbox.ErrPTYManagerClosed,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_UNAVAILABLE,
			reason:  "PTY_UNAVAILABLE",
			i18nKey: "err.unavailable",
		},
	},
	{
		target: context.Canceled,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_CANCELLED,
			reason:  "CANCELLED",
			i18nKey: "err.rpc_failed",
		},
	},
	{
		target: context.DeadlineExceeded,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_DEADLINE_EXCEEDED,
			reason:  "DEADLINE_EXCEEDED",
			i18nKey: "err.unavailable",
		},
	},
	{
		target: fs.ErrNotExist,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_NOT_FOUND,
			reason:  "NOT_FOUND",
			i18nKey: "err.not_found",
		},
	},
	{
		target: fs.ErrExist,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_ALREADY_EXISTS,
			reason:  "ALREADY_EXISTS",
			i18nKey: "err.conflict",
		},
	},
	{
		target: fs.ErrPermission,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
			reason:  "PERMISSION_DENIED",
			i18nKey: "err.permission_denied",
		},
	},
	{
		target: fs.ErrInvalid,
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_INVALID_ARGUMENT,
			reason:  "INVALID_ARGUMENT",
			i18nKey: "err.invalid_argument",
		},
	},
}

var messageRules = []messageRule{
	{substrings: []string{"review the baseline again", "review the workspace baseline"}, spec: errorSpec{code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, reason: "WORKSPACE_CHANGED", i18nKey: "err.workspace_changed"}},
	{substrings: []string{"worktree unavailable for session", "isolated workspace path has changed", "missing workspace baseline", "workspace baseline belongs to another thread", "workspace overlaps the project root"}, spec: errorSpec{code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, reason: "WORKTREE_UNAVAILABLE", i18nKey: "err.worktree_unavailable"}},
	{substrings: []string{"project requires a local git repository", "check out a local branch with a first commit"}, spec: errorSpec{code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, reason: "GIT_REQUIRED", i18nKey: "err.git_required"}},
	{substrings: []string{"resolve conflicts before creating an isolated workspace"}, spec: errorSpec{code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, reason: "GIT_CONFLICT", i18nKey: "err.git_conflict"}},
	{substrings: []string{"profile keychain locked", "profile keychain unavailable", "invalid profile keychain"}, spec: errorSpec{code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, reason: "PROFILE_KEYCHAIN", i18nKey: "err.profile_keychain"}},
	{substrings: []string{"antigravity is signed out in this profile"}, spec: errorSpec{code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, reason: "AGY_LOGIN", i18nKey: "err.agy_login"}},
	{substrings: []string{"cannot check antigravity login", "cannot verify antigravity login"}, spec: errorSpec{code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, reason: "AGY_PROBE", i18nKey: "err.agy_probe"}},
	{substrings: []string{"stop the current execution before sending", "another turn is being prepared"}, spec: errorSpec{code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, reason: "TURN_BUSY", i18nKey: "err.turn_busy"}},

	{
		substrings: []string{
			"protected path",
			"protected system path",
			"cannot grant the entire user home directory",
		},
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
			reason:  "PROTECTED_PATH_DENIED",
			i18nKey: "err.permission_denied",
		},
	},
	{
		substrings: []string{
			"approval rejected",
			"approval verification rejected",
			"untrusted device",
			"signature verification failed",
		},
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
			reason:  "TRUST_DECLINED",
			i18nKey: "err.trust_declined",
		},
	},
	{
		substrings: []string{
			"discovery permission",
			"has not been granted",
			"not configured",
			"no automated install method",
			"install command is empty",
		},
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION,
			reason:  "FAILED_PRECONDITION",
			i18nKey: "err.failed_precondition",
		},
	},
	{
		substrings: []string{
			"unavailable",
			"not initialized",
			"no active client",
			"manager is closed",
			"manager closed",
		},
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_UNAVAILABLE,
			reason:  "SERVICE_UNAVAILABLE",
			i18nKey: "err.unavailable",
		},
	},
	{
		substrings: []string{
			"not found",
			"unknown tool preset",
			"no auth import mapping",
		},
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_NOT_FOUND,
			reason:  "NOT_FOUND",
			i18nKey: "err.not_found",
		},
	},
	{
		substrings: []string{
			"already exists",
		},
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_ALREADY_EXISTS,
			reason:  "ALREADY_EXISTS",
			i18nKey: "err.conflict",
		},
	},
	{
		substrings: []string{
			"proto:",
			"is required",
			"are required",
			"cannot be empty",
			"control characters",
			"invalid ",
			"is invalid",
			"unsupported action",
			"unsupported file",
			"unsupported symlink",
			"must both be provided",
			"requires ",
		},
		spec: errorSpec{
			code:    clefpb.StatusCode_STATUS_CODE_INVALID_ARGUMENT,
			reason:  "INVALID_ARGUMENT",
			i18nKey: "err.invalid_argument",
		},
	},
}

// classifyHandlerError maps an idiomatic Go error returned by a Clef handler into an
// AIP-193-isomorphic Option C RpcError at the L0 wire egress boundary.
func classifyHandlerError(op clefpb.ClefOp, err error) *clefpb.RpcError {
	if err == nil {
		return newRpcError(
			clefpb.StatusCode_STATUS_CODE_INTERNAL,
			"RPC_FAILED",
			"err.rpc_failed",
			"unknown error",
			opMetadata(op),
		)
	}
	if remote, ok := errors.AsType[*RemoteRPCError](err); ok {
		return remoteToPBError(op, remote, err.Error())
	}
	if spec, ok := classifySentinelError(err); ok {
		return newRpcError(spec.code, spec.reason, spec.i18nKey, err.Error(), opMetadata(op))
	}
	if spec, ok := classifyMessageError(err.Error()); ok {
		return newRpcError(spec.code, spec.reason, spec.i18nKey, err.Error(), opMetadata(op))
	}
	return newRpcError(
		clefpb.StatusCode_STATUS_CODE_INTERNAL,
		"RPC_FAILED",
		"err.rpc_failed",
		err.Error(),
		opMetadata(op),
	)
}

func remoteToPBError(op clefpb.ClefOp, remote *RemoteRPCError, fallbackDetail string) *clefpb.RpcError {
	meta := cloneStringMap(remote.Metadata)
	if op != clefpb.ClefOp_CLEF_OP_UNSPECIFIED {
		if meta == nil {
			meta = make(map[string]string, 1)
		}
		if _, exists := meta["op"]; !exists {
			meta["op"] = op.String()
		}
	}
	domain := remote.Domain
	if domain == "" {
		domain = DomainClef
	}
	reason := remote.Reason
	if reason == "" {
		reason = "RPC_FAILED"
	}
	i18nKey := remote.I18NKey
	if i18nKey == "" {
		i18nKey = defaultI18NKeyForCode(remote.Code)
	}
	detail := remote.Detail
	if detail == "" {
		detail = fallbackDetail
	}
	return &clefpb.RpcError{
		Code:         remote.Code,
		Reason:       reason,
		Domain:       domain,
		I18NKey:      i18nKey,
		Detail:       detail,
		Metadata:     meta,
		RetryAfterMs: remote.RetryAfterMs,
	}
}

func classifySentinelError(err error) (errorSpec, bool) {
	for _, rule := range sentinelRules {
		if errors.Is(err, rule.target) {
			return rule.spec, true
		}
	}
	return errorSpec{}, false
}

func classifyMessageError(msg string) (errorSpec, bool) {
	lower := strings.ToLower(msg)
	for _, rule := range messageRules {
		if containsAnySubstring(lower, rule.substrings) {
			return rule.spec, true
		}
	}
	return errorSpec{}, false
}

func containsAnySubstring(lower string, subs []string) bool {
	for _, sub := range subs {
		if strings.Contains(lower, sub) {
			return true
		}
	}
	return false
}

func defaultI18NKeyForCode(code clefpb.StatusCode) string {
	switch code {
	case clefpb.StatusCode_STATUS_CODE_INVALID_ARGUMENT, clefpb.StatusCode_STATUS_CODE_OUT_OF_RANGE:
		return "err.invalid_argument"
	case clefpb.StatusCode_STATUS_CODE_NOT_FOUND:
		return "err.not_found"
	case clefpb.StatusCode_STATUS_CODE_ALREADY_EXISTS:
		return "err.conflict"
	case clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED:
		return "err.permission_denied"
	case clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION:
		return "err.failed_precondition"
	case clefpb.StatusCode_STATUS_CODE_ABORTED:
		return "err.aborted"
	case clefpb.StatusCode_STATUS_CODE_UNAVAILABLE, clefpb.StatusCode_STATUS_CODE_DEADLINE_EXCEEDED:
		return "err.unavailable"
	case clefpb.StatusCode_STATUS_CODE_UNIMPLEMENTED:
		return "err.unsupported_op"
	case clefpb.StatusCode_STATUS_CODE_UNAUTHENTICATED:
		return "err.paired_device_required"
	default:
		return "err.rpc_failed"
	}
}

func newRpcError(
	code clefpb.StatusCode,
	reason, i18nKey, detail string,
	meta map[string]string,
) *clefpb.RpcError {
	return &clefpb.RpcError{
		Code:     code,
		Reason:   reason,
		Domain:   DomainClef,
		I18NKey:  i18nKey,
		Detail:   detail,
		Metadata: meta,
	}
}

func opMetadata(op clefpb.ClefOp) map[string]string {
	if op == clefpb.ClefOp_CLEF_OP_UNSPECIFIED {
		return nil
	}
	return map[string]string{"op": op.String()}
}

func cloneStringMap(src map[string]string) map[string]string {
	if len(src) == 0 {
		return nil
	}
	cp := make(map[string]string, len(src))
	maps.Copy(cp, src)
	return cp
}
