package connector

import (
	"encoding/json"
	"errors"
)

const (
	StateUnpaired            = "unpaired"
	StateConnecting          = "connecting"
	StateOnline              = "online"
	StateOffline             = "offline"
	StateDisabledWorkstation = "disabled_workstation"
	StateAuthError           = "auth_error"

	BrowserModeIsolated = "isolated"
	BrowserModeAttach   = "attach"

	SecretKeyPrefix = "solir.connector.cluster."
	SecretKeySuffix = ".credential"
)

type DeviceCapabilities struct {
	BrowserMode            string `json:"browserMode"`
	DesktopVSCodeAvailable bool   `json:"desktopVSCodeAvailable"`
	VSCodeWebAvailable     bool   `json:"vscodeWebAvailable"`
	VSCodeWebSource        string `json:"vscodeWebSource,omitempty"`
}

type OpenIDEResult struct {
	Supported    bool   `json:"supported"`
	Source       string `json:"source"`
	OpenedTarget string `json:"openedTarget,omitempty"`
	URL          string `json:"url,omitempty"`
}

var (
	ErrNotPaired          = errors.New("connector cluster is not paired")
	ErrOffline            = errors.New("connector tunnel is offline")
	ErrForbiddenDirectory = errors.New("directory is not authorized or violates security red lines")
	ErrUnsupportedMethod  = errors.New("connector method is unsupported")
	ErrInvalidRequest     = errors.New("invalid connector request")
)

type RPCError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *RPCError) Error() string {
	if e == nil {
		return ""
	}
	return e.Code + ": " + e.Message
}

type DispatchedDirectory struct {
	ID           string `json:"id"`
	Path         string `json:"path"`
	Label        string `json:"label"`
	Branch       string `json:"branch,omitempty"`
	AuthorizedAt string `json:"authorizedAt,omitempty"`
}

type Frame struct {
	Type           string                `json:"type"`
	ID             string                `json:"id,omitempty"`
	Method         string                `json:"method,omitempty"`
	Params         json.RawMessage       `json:"params,omitempty"`
	Result         json.RawMessage       `json:"result,omitempty"`
	Error          *RPCError             `json:"error,omitempty"`
	Dirs           []DispatchedDirectory `json:"directories,omitempty"`
	Revision       uint64                `json:"revision,omitempty"`
	SubscriptionID string                `json:"subscriptionId,omitempty"`
	Event          json.RawMessage       `json:"event,omitempty"`
}

type ClusterProfile struct {
	ClusterID       string                `json:"clusterId"`
	Label           string                `json:"label"`
	EndpointURL     string                `json:"endpointUrl"`
	Paired          bool                  `json:"paired"`
	State           string                `json:"state"`
	DeviceID        string                `json:"deviceId,omitempty"`
	DeviceName      string                `json:"deviceName,omitempty"`
	WorkspaceID     string                `json:"workspaceId,omitempty"`
	UserDisplayName string                `json:"userDisplayName,omitempty"`
	UserEmail       string                `json:"userEmail,omitempty"`
	Revision        uint64                `json:"revision"`
	LastSeenUnixMs  int64                 `json:"lastSeenUnixMs,omitempty"`
	StatusReason    string                `json:"statusReason,omitempty"`
	Directories     []DispatchedDirectory `json:"directories,omitempty"`
	Capabilities    DeviceCapabilities    `json:"capabilities"`
}

type Snapshot struct {
	ActiveClusterID string           `json:"activeClusterId"`
	Profiles        []ClusterProfile `json:"profiles"`
}

type RemoteWorkspaceEvent struct {
	ConversationID string          `json:"conversationId"`
	WorkspaceID    string          `json:"workspaceId"`
	Cursor         uint64          `json:"cursor"`
	TurnID         string          `json:"turnId,omitempty"`
	Sequence       uint64          `json:"sequence,omitempty"`
	Type           string          `json:"type"`
	Data           json.RawMessage `json:"data,omitempty"`
}

type JobStatusPayload struct {
	JobID       string `json:"jobId"`
	DirectoryID string `json:"directoryId,omitempty"`
	Command     string `json:"command,omitempty"`
	State       string `json:"state"`
	ExitCode    int    `json:"exitCode"`
	StdoutTail  string `json:"stdoutTail,omitempty"`
	StderrTail  string `json:"stderrTail,omitempty"`
	Error       string `json:"error,omitempty"`
}

func ClusterSecretKey(clusterID string) string {
	return SecretKeyPrefix + clusterID + SecretKeySuffix
}
