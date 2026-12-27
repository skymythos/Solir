package connector

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const maxRPCReadBytes = 2 << 20

type fsTargetParams struct {
	DirectoryID string `json:"directoryId"`
	WorkspaceID string `json:"workspaceId"`
	Path        string `json:"path"`
	Content     string `json:"content"`
	Recursive   bool   `json:"recursive"`
}

func (p fsTargetParams) resolvedDirectoryID() string {
	if strings.TrimSpace(p.DirectoryID) != "" {
		return p.DirectoryID
	}
	return p.WorkspaceID
}

type procExecParams struct {
	DirectoryID string            `json:"directoryId"`
	WorkspaceID string            `json:"workspaceId"`
	Cwd         string            `json:"cwd"`
	Command     string            `json:"command"`
	Argv        []string          `json:"argv"`
	Args        []string          `json:"args"`
	Env         map[string]string `json:"env"`
	TimeoutMs   int64             `json:"timeoutMs"`
	JobID       string            `json:"jobId"`
}

func (p procExecParams) resolvedDirectoryID() string {
	if strings.TrimSpace(p.DirectoryID) != "" {
		return p.DirectoryID
	}
	return p.WorkspaceID
}

func (m *Manager) handleDeviceRPCRequest(ctx context.Context, frame Frame) Frame {
	res, rpcErr := m.dispatchIncomingRPC(ctx, frame.Method, frame.Params)
	if rpcErr != nil {
		return Frame{Type: "rpc_response", ID: frame.ID, Error: rpcErr}
	}
	if len(res) == 0 {
		res = json.RawMessage(`{}`)
	}
	return Frame{Type: "rpc_response", ID: frame.ID, Result: res}
}

func (m *Manager) dispatchIncomingRPC(ctx context.Context, method string, params json.RawMessage) (json.RawMessage, *RPCError) {
	switch method {
	case "fs.list", "fs.read", "fs.write", "fs.stat", "fs.mkdir", "fs.remove":
		return m.handleFSRPC(method, params)
	case "fs.tree", "fs.statRead", "fs.mutate":
		return m.handleWorkspaceFSRPC(method, params)
	case "fs.listDirs", "fs.pickNativeDirectory", "ide.openVSCodeWeb", "browser.openURL", "browser.configure":
		return m.handleDesktopBridgeRPC(ctx, method, params)
	case "git.fileDiff":
		return m.handleGitFileDiffRPC(ctx, params)
	case "git.status", "git.diff", "git.changes":
		return m.handleGitRPC(ctx, method, params)
	case "proc.exec":
		return m.handleProcExecRPC(ctx, params)
	case "job.start", "job.status", "job.cancel", "job.list":
		return m.handleJobRPC(method, params)
	default:
		return nil, &RPCError{Code: "unsupported_method", Message: method}
	}
}

func (m *Manager) resolveAuthorizedTarget(directoryID, target string) (DispatchedDirectory, string, *RPCError) {
	dirs := m.activeDirectories()
	if len(dirs) == 0 {
		return DispatchedDirectory{}, "", &RPCError{Code: "forbidden_directory", Message: "no authorized directories"}
	}
	trimmedID := strings.TrimSpace(directoryID)
	if trimmedID != "" {
		return m.resolveByDirectoryID(dirs, trimmedID, target)
	}
	return m.resolveByTargetPath(dirs, target)
}

func (m *Manager) resolveByDirectoryID(dirs []DispatchedDirectory, dirID, target string) (DispatchedDirectory, string, *RPCError) {
	for _, d := range dirs {
		if d.ID != dirID {
			continue
		}
		validRoot, err := sandbox.ValidateConnectorDirectory(d.Path, m.cfg.UserHome)
		if err != nil {
			return DispatchedDirectory{}, "", &RPCError{Code: "forbidden_directory", Message: err.Error()}
		}
		full, err := sandbox.ValidateJailedPath(validRoot, target)
		if err != nil {
			return DispatchedDirectory{}, "", &RPCError{Code: "forbidden_directory", Message: err.Error()}
		}
		d.Path = validRoot
		return d, full, nil
	}
	return DispatchedDirectory{}, "", &RPCError{Code: "forbidden_directory", Message: "unknown directoryId"}
}

func (m *Manager) resolveByTargetPath(dirs []DispatchedDirectory, target string) (DispatchedDirectory, string, *RPCError) {
	for _, d := range dirs {
		validRoot, err := sandbox.ValidateConnectorDirectory(d.Path, m.cfg.UserHome)
		if err != nil {
			continue
		}
		full, err := sandbox.ValidateJailedPath(validRoot, target)
		if err == nil {
			d.Path = validRoot
			return d, full, nil
		}
	}
	return DispatchedDirectory{}, "", &RPCError{Code: "forbidden_directory", Message: "target outside authorized directories"}
}

func (m *Manager) handleFSRPC(method string, params json.RawMessage) (json.RawMessage, *RPCError) {
	var in fsTargetParams
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	_, fullPath, rpcErr := m.resolveAuthorizedTarget(in.resolvedDirectoryID(), in.Path)
	if rpcErr != nil {
		return nil, rpcErr
	}
	switch method {
	case "fs.list":
		return fsListJSON(fullPath)
	case "fs.read":
		return fsReadJSON(fullPath)
	case "fs.write":
		return fsWriteJSON(fullPath, in.Content)
	case "fs.stat":
		return fsStatJSON(fullPath)
	case "fs.mkdir":
		return fsMkdirJSON(fullPath)
	case "fs.remove":
		return fsRemoveJSON(fullPath, in.Recursive)
	default:
		return nil, &RPCError{Code: "unsupported_method", Message: method}
	}
}

func fsListJSON(dirPath string) (json.RawMessage, *RPCError) {
	entries, err := os.ReadDir(dirPath)
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	type item struct {
		Name  string `json:"name"`
		Path  string `json:"path"`
		IsDir bool   `json:"isDir"`
		Size  int64  `json:"size"`
	}
	out := make([]item, 0, len(entries))
	for _, entry := range entries {
		var size int64
		if info, infoErr := entry.Info(); infoErr == nil {
			size = info.Size()
		}
		out = append(out, item{
			Name:  entry.Name(),
			Path:  filepath.Join(dirPath, entry.Name()),
			IsDir: entry.IsDir(),
			Size:  size,
		})
	}
	slices.SortFunc(out, func(a, b item) int {
		if a.IsDir != b.IsDir {
			if a.IsDir {
				return -1
			}
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	return marshalRPCJSON(struct {
		Path    string `json:"path"`
		Entries []item `json:"entries"`
	}{Path: dirPath, Entries: out})
}

func fsReadJSON(filePath string) (json.RawMessage, *RPCError) {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	truncated := false
	if len(data) > maxRPCReadBytes {
		data = data[:maxRPCReadBytes]
		truncated = true
	}
	return marshalRPCJSON(struct {
		Path      string `json:"path"`
		Content   string `json:"content"`
		Size      int    `json:"size"`
		Truncated bool   `json:"truncated"`
	}{Path: filePath, Content: string(data), Size: len(data), Truncated: truncated})
}

func fsWriteJSON(filePath, content string) (json.RawMessage, *RPCError) {
	if err := os.MkdirAll(filepath.Dir(filePath), 0o755); err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	if err := os.WriteFile(filePath, []byte(content), 0o600); err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	return marshalRPCJSON(struct {
		Path    string `json:"path"`
		Written int    `json:"written"`
	}{Path: filePath, Written: len(content)})
}

func fsStatJSON(targetPath string) (json.RawMessage, *RPCError) {
	info, err := os.Stat(targetPath)
	if err != nil {
		return nil, &RPCError{Code: "not_found", Message: err.Error()}
	}
	return marshalRPCJSON(struct {
		Path    string `json:"path"`
		Name    string `json:"name"`
		IsDir   bool   `json:"isDir"`
		Size    int64  `json:"size"`
		ModTime int64  `json:"modTimeUnixMs"`
	}{
		Path:    targetPath,
		Name:    info.Name(),
		IsDir:   info.IsDir(),
		Size:    info.Size(),
		ModTime: info.ModTime().UTC().UnixMilli(),
	})
}

func fsMkdirJSON(dirPath string) (json.RawMessage, *RPCError) {
	if err := os.MkdirAll(dirPath, 0o755); err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	return marshalRPCJSON(struct {
		Created bool   `json:"created"`
		Path    string `json:"path"`
	}{Created: true, Path: dirPath})
}

func fsRemoveJSON(targetPath string, recursive bool) (json.RawMessage, *RPCError) {
	var err error
	if recursive {
		err = os.RemoveAll(targetPath)
	} else {
		err = os.Remove(targetPath)
	}
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	return marshalRPCJSON(struct {
		Removed bool   `json:"removed"`
		Path    string `json:"path"`
	}{Removed: true, Path: targetPath})
}

func (m *Manager) handleGitRPC(ctx context.Context, method string, params json.RawMessage) (json.RawMessage, *RPCError) {
	var in fsTargetParams
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	dir, _, rpcErr := m.resolveAuthorizedTarget(in.resolvedDirectoryID(), "")
	if rpcErr != nil {
		return nil, rpcErr
	}
	argv := gitArgvForMethod(method, in.Path)
	if len(argv) == 0 {
		return nil, &RPCError{Code: "unsupported_method", Message: method}
	}
	res, err := sandbox.RunConnectorCommand(ctx, sandbox.ConnectorCommandSpec{
		Driver:      m.cfg.Driver,
		SandboxRoot: m.cfg.SandboxRoot,
		UserHome:    m.cfg.UserHome,
		RootDir:     dir.Path,
		Argv:        argv,
		Limit:       sandbox.GitQueryLimit(),
	})
	if err != nil {
		return nil, &RPCError{Code: "exec_failed", Message: err.Error()}
	}
	return marshalRPCJSON(struct {
		ExitCode int    `json:"exitCode"`
		Stdout   string `json:"stdout"`
		Stderr   string `json:"stderr"`
	}{ExitCode: res.ExitCode, Stdout: res.Stdout, Stderr: res.Stderr})
}

func gitArgvForMethod(method, filePath string) []string {
	switch method {
	case "git.status", "git.changes":
		return []string{"git", "status", "--porcelain=v1", "-b"}
	case "git.diff":
		if trimmed := strings.TrimSpace(filePath); trimmed != "" {
			return []string{"git", "diff", "--", trimmed}
		}
		return []string{"git", "diff"}
	default:
		return nil
	}
}

func (m *Manager) handleProcExecRPC(ctx context.Context, params json.RawMessage) (json.RawMessage, *RPCError) {
	spec, _, rpcErr := m.buildExecSpec(params)
	if rpcErr != nil {
		return nil, rpcErr
	}
	res, err := sandbox.RunConnectorCommand(ctx, spec)
	if err != nil {
		return nil, &RPCError{Code: "exec_failed", Message: err.Error()}
	}
	return marshalRPCJSON(struct {
		ExitCode int    `json:"exitCode"`
		Stdout   string `json:"stdout"`
		Stderr   string `json:"stderr"`
		TimedOut bool   `json:"timedOut"`
	}{ExitCode: res.ExitCode, Stdout: res.Stdout, Stderr: res.Stderr, TimedOut: res.TimedOut})
}

func (m *Manager) handleJobRPC(method string, params json.RawMessage) (json.RawMessage, *RPCError) {
	switch method {
	case "job.start":
		return m.handleJobStart(params)
	case "job.status", "job.cancel":
		return m.handleJobQueryOrCancel(method, params)
	case "job.list":
		raw, err := m.jobs.MarshalListJSON()
		if err != nil {
			return nil, &RPCError{Code: "encode_failed", Message: err.Error()}
		}
		return raw, nil
	default:
		return nil, &RPCError{Code: "unsupported_method", Message: method}
	}
}

func (m *Manager) handleJobStart(params json.RawMessage) (json.RawMessage, *RPCError) {
	var in procExecParams
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	spec, dirID, rpcErr := m.buildExecSpec(params)
	if rpcErr != nil {
		return nil, rpcErr
	}
	status, err := m.jobs.Start(m.baseCtx(), spec, dirID, in.JobID)
	if err != nil {
		return nil, &RPCError{Code: "job_conflict", Message: err.Error()}
	}
	return marshalRPCJSON(status)
}

func (m *Manager) handleJobQueryOrCancel(method string, params json.RawMessage) (json.RawMessage, *RPCError) {
	var in struct {
		JobID string `json:"jobId"`
	}
	if err := unmarshalOptionalJSON(params, &in); err != nil || strings.TrimSpace(in.JobID) == "" {
		return nil, &RPCError{Code: "invalid_request", Message: "jobId is required"}
	}
	var (
		status JobStatusPayload
		ok     bool
	)
	if method == "job.cancel" {
		status, ok = m.jobs.Cancel(in.JobID)
	} else {
		status, ok = m.jobs.Status(in.JobID)
	}
	if !ok {
		return nil, &RPCError{Code: "not_found", Message: in.JobID}
	}
	return marshalRPCJSON(status)
}

func (m *Manager) buildExecSpec(params json.RawMessage) (sandbox.ConnectorCommandSpec, string, *RPCError) {
	var in procExecParams
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return sandbox.ConnectorCommandSpec{}, "", &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	dir, _, rpcErr := m.resolveAuthorizedTarget(in.resolvedDirectoryID(), in.Cwd)
	if rpcErr != nil {
		return sandbox.ConnectorCommandSpec{}, "", rpcErr
	}
	argv := resolveCommandArgv(in)
	if len(argv) == 0 {
		return sandbox.ConnectorCommandSpec{}, "", &RPCError{Code: "invalid_request", Message: "command is required"}
	}
	limit, err := sandbox.ParseCommandLimit(in.TimeoutMs)
	if err != nil {
		return sandbox.ConnectorCommandSpec{}, "", &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	return sandbox.ConnectorCommandSpec{
		Driver:      m.cfg.Driver,
		SandboxRoot: m.cfg.SandboxRoot,
		UserHome:    m.cfg.UserHome,
		RootDir:     dir.Path,
		Argv:        argv,
		Env:         in.Env,
		Limit:       limit,
	}, dir.ID, nil
}

func resolveCommandArgv(in procExecParams) []string {
	if len(in.Argv) > 0 && strings.TrimSpace(in.Argv[0]) != "" {
		return in.Argv
	}
	if cmd := strings.TrimSpace(in.Command); cmd != "" {
		if len(in.Args) > 0 {
			return append([]string{cmd}, in.Args...)
		}
		return []string{"sh", "-c", cmd}
	}
	return nil
}

func marshalRPCJSON(v any) (json.RawMessage, *RPCError) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, &RPCError{Code: "encode_failed", Message: err.Error()}
	}
	return raw, nil
}

func unmarshalOptionalJSON(raw json.RawMessage, dst any) error {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	if !json.Valid([]byte(trimmed)) {
		return errors.New("malformed JSON payload")
	}
	return json.Unmarshal(raw, dst)
}
