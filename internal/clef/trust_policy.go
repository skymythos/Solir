package clef

import (
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

// OpTrustTier defines the minimum native transport trust level required to invoke a ClefOp.
// Plain browser/WebSocket transports are not supported and fail closed on every ClefOp.
type OpTrustTier uint8

const (
	// TrustPairedDevice requires a local OS IPC host (unix-socket / named-pipe) or a paired
	// Ed25519 remote native device over Iroh P2P.
	TrustPairedDevice OpTrustTier = iota + 1
	// TrustLocalHostOnly requires a strictly local OS IPC peer (unix-socket / named-pipe only).
	TrustLocalHostOnly
)

var opTrustTiers = map[clefpb.ClefOp]OpTrustTier{
	clefpb.ClefOp_CLEF_OP_TERMINAL_SOURCES:             TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_NAVIGATION_SETTINGS:          TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_CODE_NAVIGATION:              TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_FILE_VIEWER:                  TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP:            TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_CREATE:               TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_DELETE:               TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_PURGE_ARCHIVED:       TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_PREPARE_HANDOFF:      TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_RECEIPT:              TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_SEND:                 TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_STOP:                 TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_FORK:                 TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED:         TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_UPLOAD_ATTACHMENT:    TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS:          TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_MERGE:                TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_A2UI_ACTION:          TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SANDBOX_GET:                  TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_TOOLS_LIST:                   TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_DIFF:                 TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE:            TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROFILES_LIST:                TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_AUTOMATIONS_LIST:             TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_BLOB_FETCH:                   TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SETTINGS_SET_LOCALE:          TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST:             TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_USER_INPUT_REQUEST:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SANDBOX_ALLOW_DOMAIN:         TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SANDBOX_REMOVE_DOMAIN:        TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_CREATE:               TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_DELETE:               TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_SET_ARCHIVED:         TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_LIST_THREADS:         TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_MEMORY_GET:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_MEMORY_SET:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACTS_LIST:       TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACT_READ:        TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACT_DELETE:      TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROFILES_UPSERT:              TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROFILES_DELETE:              TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_AUTOMATIONS_DELETE:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_AUTOMATIONS_RUN:              TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SETTINGS_SET_PERMISSION_MODE: TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PTY_LIST:                     TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_WORKTREE_LIST:                TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_CONNECTOR_STATUS_GET:         TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_CONNECTOR_CLUSTER_SWITCH:     TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_CONNECTOR_REMOTE_REFRESH:     TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_REMOTE_PROJECT_CREATE:        TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_REMOTE_THREAD_CREATE:         TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_STEER:                TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT:         TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_LIST:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_SET_PINNED:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_GET:        TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_LIST:            TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_AUDIT_RECEIPTS_LIST:          TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_HOOKS_LIST:                   TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_AUTOMATIONS_RUN_HISTORY:      TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PLUGINS_LIST:                 TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_REMOTE_SSH_LIST:              TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_ATTENTION_ACK:                TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_TAKEOVER_LOCAL:       TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_COMPACT:              TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SESSION_SEARCH:               TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_LIST:         TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_GIT_STATUS:                   TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_GET:           TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_PORTS_LIST:                   TrustPairedDevice,
	clefpb.ClefOp_CLEF_OP_GITHUB_PR_STATUS:             TrustPairedDevice,

	clefpb.ClefOp_CLEF_OP_REMOTE_SSH_UPSERT:     TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_REMOTE_SSH_DELETE:     TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_REMOTE_SSH_CONNECT:    TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_REMOTE_SSH_DISCONNECT: TrustLocalHostOnly,

	clefpb.ClefOp_CLEF_OP_HOOKS_RELOAD:                 TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_HOOKS_TEST:                   TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PLUGINS_INSTALL:              TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PLUGINS_UPDATE:               TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PLUGINS_TOGGLE:               TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PLUGINS_REMOVE:               TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PLUGINS_CONFIGURE:            TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PLUGINS_TEST_CONNECTION:      TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PLUGINS_RECONNECT:            TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PLUGINS_ACTION:               TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION:           TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_UPDATER_CHECK:                TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_UPDATER_STAGE:                TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_UPSERT:       TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_DELETE:       TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_SET_ACTIVE:   TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_SET_FAILOVER: TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_TOOLS_CHECK_UPDATES:          TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PROJECT_CREATE_DIR:           TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PROJECT_RENAME_PATH:          TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PROJECT_DELETE_PATH:          TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GIT_STAGE_UNSTAGE:            TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GIT_CHANGE_HUNK:              TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GIT_DISCARD:                  TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GIT_COMMIT:                   TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GIT_BRANCHES:                 TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GIT_STASH:                    TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GIT_LOG_AND_SYNC:             TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_RUN_SCRIPT:    TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PORTS_KILL:                   TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GITHUB_PR_CREATE:             TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_REVERT:               TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_SELECT_RESPONSE:      TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_NOTES:                TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_PREDICTION:           TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_REVISE:               TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_GOAL:                 TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_PROCESSES:            TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_RECOVER:        TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GITHUB_PR_REVIEW:             TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW:       TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY:         TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_SCAN:         TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_STORAGE_CLEANUP_RUN:          TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_TOOLS_DETECT_HOST_APPS:       TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_PREVIEW:        TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_APPLY:          TrustLocalHostOnly,

	clefpb.ClefOp_CLEF_OP_CONNECTOR_PAIR_EXCHANGE:        TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_CONNECTOR_UNPAIR:               TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_CONNECTOR_DIRECTORIES_SAVE:     TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH:     TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_CREATE:      TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_RESOLVE:     TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_SET:               TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY:            TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_GUARDIAN_OVERRIDE:              TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PTY_SPAWN:                      TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PTY_RESIZE:                     TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_PTY_KILL:                       TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_WORKTREE_CREATE:                TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_WORKTREE_DELETE:                TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_MOVE_ROOT:              TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_SET_DISCOVERY:          TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_GRANT_PATH:             TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_REVOKE_PATH:            TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_CHECK_AUTH:             TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_IMPORT_AUTH:            TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_SANDBOX_SET_COMPUTER_USE:       TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_TOOLS_SCAN:                     TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_TOOLS_SET_PATH:                 TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_TOOLS_INSTALL:                  TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_TOOLS_UPGRADE:                  TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_MAAS_UPSERT_PROVIDER:           TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_MAAS_SYNC_PROVIDER:             TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_MAAS_UPDATE_ASSIGNMENTS:        TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_MAAS_SET_PROVIDER_ENABLED:      TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_MAAS_DELETE_PROVIDER:           TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_MAAS_SET_CLI_ROUTING:           TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_SCAN:       TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_PUSH:       TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_EXPORT_ZIP: TrustLocalHostOnly,
	clefpb.ClefOp_CLEF_OP_CONNECTOR_SET_BROWSER_MODE:     TrustLocalHostOnly,
}

// AuthorizeOp enforces Solir's 2-tier native transport trust matrix unconditionally (zero dev backdoors).
func AuthorizeOp(peer PeerContext, op clefpb.ClefOp) (code clefpb.StatusCode, reason, i18nKey string, allowed bool) {
	tier, ok := opTrustTiers[op]
	if !ok {
		return clefpb.StatusCode_STATUS_CODE_UNIMPLEMENTED, "UNSUPPORTED_OP", "err.unsupported_op", false
	}
	switch tier {
	case TrustPairedDevice:
		if isLocalIPCTransport(peer.Transport) {
			return clefpb.StatusCode_STATUS_CODE_OK, "", "", true
		}
		if peer.Transport == "iroh-p2p" && peer.DevicePubKeyHex != "" {
			return clefpb.StatusCode_STATUS_CODE_OK, "", "", true
		}
		return clefpb.StatusCode_STATUS_CODE_UNAUTHENTICATED, "ERR_PAIRED_DEVICE_REQUIRED", "err.paired_device_required", false
	case TrustLocalHostOnly:
		if isLocalIPCTransport(peer.Transport) {
			return clefpb.StatusCode_STATUS_CODE_OK, "", "", true
		}
		return clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, "ERR_NATIVE_HOST_REQUIRED", "err.native_host_required", false
	default:
		return clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, "ERR_NATIVE_HOST_REQUIRED", "err.native_host_required", false
	}
}

func isLocalIPCTransport(transport string) bool {
	return transport == "unix-socket" || transport == "named-pipe"
}
