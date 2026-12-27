package connector

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const initialDirectoryCapacity = 64

const (
	fileActionWrite  = "write"
	fileActionCreate = "create"
	fileActionMkdir  = "mkdir"
	fileActionRename = "rename"
	fileActionDelete = "delete"
	fileModified     = "M"
	fileDeleted      = "D"
	fileAdded        = "A"
)

const maxTreeFiles = 2000

type workspaceFileEntry struct {
	Path      string     `json:"path"`
	Name      string     `json:"name"`
	Kind      string     `json:"kind"`
	Size      int64      `json:"size"`
	UpdatedAt *time.Time `json:"updatedAt,omitempty"`
}

func (m *Manager) handleWorkspaceFSRPC(method string, params json.RawMessage) (json.RawMessage, *RPCError) {
	switch method {
	case methodFSTree:
		return m.handleFSTreeRPC(params)
	case methodFSStatRead:
		return m.handleFSStatReadRPC(params)
	case methodFSMutate:
		return m.handleFSMutateRPC(params)
	default:
		return nil, &RPCError{Code: "unsupported_method", Message: method}
	}
}

func (m *Manager) handleFSTreeRPC(params json.RawMessage) (json.RawMessage, *RPCError) {
	in, rpcErr := m.fileTarget(params, directoryRoot)
	if rpcErr != nil {
		return nil, rpcErr
	}
	root := in.fullPath
	files := make([]workspaceFileEntry, 0, initialDirectoryCapacity)
	truncated := false
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == root {
			return nil
		}
		if d.IsDir() && (d.Name() == ".git" || d.Name() == "node_modules") {
			return filepath.SkipDir
		}
		if len(files) >= maxTreeFiles {
			truncated = true
			return fs.SkipAll
		}
		files = append(files, buildWorkspaceFileEntry(root, path, d))
		return nil
	})
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	slices.SortFunc(files, func(a, b workspaceFileEntry) int {
		return strings.Compare(a.Path, b.Path)
	})
	return marshalRPCJSON(struct {
		Files     []workspaceFileEntry `json:"files"`
		Truncated bool                 `json:"truncated"`
	}{Files: files, Truncated: truncated})
}

func buildWorkspaceFileEntry(root, path string, d fs.DirEntry) workspaceFileEntry {
	rel, err := filepath.Rel(root, path)
	if err != nil {
		rel = d.Name()
	}
	kind := "file"
	if d.IsDir() {
		kind = "dir"
	}
	var size int64
	var updatedAt *time.Time
	if info, infoErr := d.Info(); infoErr == nil {
		size = info.Size()
		t := info.ModTime().UTC()
		updatedAt = &t
	}
	return workspaceFileEntry{
		Path:      filepath.ToSlash(rel),
		Name:      d.Name(),
		Kind:      kind,
		Size:      size,
		UpdatedAt: updatedAt,
	}
}

func (m *Manager) handleFSStatReadRPC(params json.RawMessage) (json.RawMessage, *RPCError) {
	in, rpcErr := m.fileTarget(params, requiredFile)
	if rpcErr != nil {
		return nil, rpcErr
	}
	fullPath := in.fullPath
	info, err := os.Stat(fullPath)
	if err != nil {
		return nil, &RPCError{Code: "not_found", Message: err.Error()}
	}
	data, err := os.ReadFile(fullPath)
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	if len(data) > maxRPCReadBytes {
		data = data[:maxRPCReadBytes]
	}
	isBin := bytes.IndexByte(data, 0) >= 0
	t := info.ModTime().UTC()
	return marshalRPCJSON(struct {
		Path          string     `json:"path"`
		Size          int64      `json:"size"`
		UpdatedAt     *time.Time `json:"updatedAt,omitempty"`
		Binary        bool       `json:"binary"`
		Editable      bool       `json:"editable"`
		ContentBase64 string     `json:"contentBase64"`
	}{
		Path:          in.Path,
		Size:          info.Size(),
		UpdatedAt:     &t,
		Binary:        isBin,
		Editable:      !isBin && info.Size() <= maxRPCReadBytes,
		ContentBase64: base64.StdEncoding.EncodeToString(data),
	})
}

type fsMutateParams struct {
	directorySelector
	Action        string `json:"action"`
	Path          string `json:"path"`
	TargetPath    string `json:"targetPath"`
	ContentBase64 string `json:"contentBase64"`
	Overwrite     bool   `json:"overwrite"`
}

func (m *Manager) handleFSMutateRPC(params json.RawMessage) (json.RawMessage, *RPCError) {
	var in fsMutateParams
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	dirID := in.resolvedDirectoryID()
	_, fullPath, rpcErr := m.resolveAuthorizedTarget(dirID, in.Path)
	if rpcErr != nil {
		return nil, rpcErr
	}
	if err := executeFSMutateAction(m, dirID, fullPath, in); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	return marshalRPCJSON(struct {
		OK        bool       `json:"ok"`
		Path      string     `json:"path"`
		UpdatedAt *time.Time `json:"updatedAt,omitempty"`
	}{OK: true, Path: in.Path, UpdatedAt: &now})
}

func executeFSMutateAction(m *Manager, dirID, fullPath string, in fsMutateParams) *RPCError {
	switch in.Action {
	case fileActionWrite, fileActionCreate:
		rawBytes, err := base64.StdEncoding.DecodeString(in.ContentBase64)
		if err != nil {
			return &RPCError{Code: "invalid_request", Message: err.Error()}
		}
		if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
			return &RPCError{Code: "io_error", Message: err.Error()}
		}
		if err := os.WriteFile(fullPath, rawBytes, 0o600); err != nil {
			return &RPCError{Code: "io_error", Message: err.Error()}
		}
		return nil
	case fileActionMkdir:
		if err := os.MkdirAll(fullPath, 0o755); err != nil {
			return &RPCError{Code: "io_error", Message: err.Error()}
		}
		return nil
	case fileActionRename:
		_, dstPath, rpcErr := m.resolveAuthorizedTarget(dirID, in.TargetPath)
		if rpcErr != nil {
			return rpcErr
		}
		if err := os.Rename(fullPath, dstPath); err != nil {
			return &RPCError{Code: "io_error", Message: err.Error()}
		}
		return nil
	case fileActionDelete:
		if err := os.RemoveAll(fullPath); err != nil {
			return &RPCError{Code: "io_error", Message: err.Error()}
		}
		return nil
	default:
		return &RPCError{Code: "invalid_request", Message: "unsupported fs.mutate action"}
	}
}

func (m *Manager) handleGitFileDiffRPC(ctx context.Context, params json.RawMessage) (json.RawMessage, *RPCError) {
	in, rpcErr := m.fileTarget(params, requiredFile)
	if rpcErr != nil {
		return nil, rpcErr
	}
	dir, fullPath := in.dir, in.fullPath
	rel, err := filepath.Rel(dir.Path, fullPath)
	if err != nil {
		return nil, &RPCError{Code: "forbidden_directory", Message: err.Error()}
	}
	res, err := sandbox.RunConnectorCommand(ctx, sandbox.ConnectorCommandSpec{
		Driver:      m.cfg.Driver,
		SandboxRoot: m.cfg.SandboxRoot,
		UserHome:    m.cfg.UserHome,
		RootDir:     dir.Path,
		Argv:        []string{"git", "show", "HEAD:" + filepath.ToSlash(rel)},
		Limit:       sandbox.GitDiffLimit(),
	})
	original := ""
	if err == nil && res.ExitCode == 0 {
		original = res.Stdout
	}
	modifiedBytes, readErr := os.ReadFile(fullPath)
	modified := ""
	isBin := false
	status := fileModified
	if readErr != nil {
		status = fileDeleted
	} else {
		isBin = bytes.IndexByte(modifiedBytes, 0) >= 0
		if !isBin {
			modified = string(modifiedBytes)
		}
		if original == "" {
			status = fileAdded
		}
	}
	return marshalRPCJSON(struct {
		Path      string `json:"path"`
		Status    string `json:"status"`
		Binary    bool   `json:"binary"`
		Original  string `json:"original"`
		Modified  string `json:"modified"`
		Truncated bool   `json:"truncated"`
	}{
		Path:     in.Path,
		Status:   status,
		Binary:   isBin,
		Original: original,
		Modified: modified,
	})
}
