package connector

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (m *Manager) handleDesktopBridgeRPC(ctx context.Context, method string, params json.RawMessage) (json.RawMessage, *RPCError) {
	switch method {
	case "fs.listDirs":
		return m.handleFSListDirsRPC(params)
	case "fs.pickNativeDirectory":
		return m.handleFSPickNativeDirectoryRPC(ctx, params)
	case "ide.openVSCodeWeb":
		return m.handleIDEOpenRPC(ctx, params)
	case "browser.openURL":
		return m.handleBrowserOpenURLRPC(ctx, params)
	case "browser.configure":
		return m.handleBrowserConfigureRPC(params)
	default:
		return nil, &RPCError{Code: "unsupported_method", Message: method}
	}
}

func (m *Manager) handleFSListDirsRPC(params json.RawMessage) (json.RawMessage, *RPCError) {
	var in struct {
		Path string `json:"path"`
	}
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	validRoot, rpcErr := m.resolveBrowseRoot(in.Path)
	if rpcErr != nil {
		return nil, rpcErr
	}
	entries, err := os.ReadDir(validRoot)
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	type dirEntry struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	out := make([]dirEntry, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		candidate := filepath.Join(validRoot, entry.Name())
		if _, vErr := sandbox.ValidateConnectorDirectory(candidate, m.cfg.UserHome); vErr != nil {
			continue
		}
		out = append(out, dirEntry{Name: entry.Name(), Path: candidate})
	}
	slices.SortFunc(out, func(a, b dirEntry) int {
		return strings.Compare(a.Name, b.Name)
	})
	return marshalRPCJSON(struct {
		Path        string     `json:"path"`
		Parent      string     `json:"parent"`
		Directories []dirEntry `json:"directories"`
	}{
		Path:        validRoot,
		Parent:      filepath.Dir(validRoot),
		Directories: out,
	})
}

func (m *Manager) resolveBrowseRoot(rawPath string) (string, *RPCError) {
	target := strings.TrimSpace(rawPath)
	cleanHome := filepath.Clean(m.cfg.UserHome)
	if target == "" || target == "~" || filepath.Clean(target) == cleanHome {
		if cleanHome == "" || cleanHome == "." {
			return "", &RPCError{Code: "forbidden_directory", Message: "user home is unavailable"}
		}
		return cleanHome, nil
	}
	if after, ok := strings.CutPrefix(target, "~/"); ok {
		target = filepath.Join(cleanHome, after)
	}
	validRoot, err := sandbox.ValidateConnectorDirectory(target, m.cfg.UserHome)
	if err != nil {
		return "", &RPCError{Code: "forbidden_directory", Message: err.Error()}
	}
	return validRoot, nil
}

func (m *Manager) handleFSPickNativeDirectoryRPC(ctx context.Context, params json.RawMessage) (json.RawMessage, *RPCError) {
	var in struct {
		Prompt string `json:"prompt"`
	}
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	if m.cfg.PickDirectory == nil {
		return marshalRPCJSON(map[string]any{
			"headlessFallbackRequired": true,
			"cancelled":                false,
		})
	}
	picked, cancelled, err := m.cfg.PickDirectory(ctx, in.Prompt)
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	if cancelled || strings.TrimSpace(picked) == "" {
		return marshalRPCJSON(map[string]any{"cancelled": true})
	}
	validPath, err := sandbox.ValidateConnectorDirectory(picked, m.cfg.UserHome)
	if err != nil {
		return nil, &RPCError{Code: "forbidden_directory", Message: err.Error()}
	}
	return marshalRPCJSON(map[string]any{
		"cancelled": false,
		"path":      validPath,
		"label":     filepath.Base(validPath),
	})
}

func (m *Manager) handleIDEOpenRPC(ctx context.Context, params json.RawMessage) (json.RawMessage, *RPCError) {
	var in struct {
		WorkspaceID      string `json:"workspaceId"`
		DirectoryID      string `json:"directoryId"`
		Target           string `json:"target"`
		InstallIfMissing bool   `json:"installIfMissing"`
	}
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	dirID := in.DirectoryID
	if strings.TrimSpace(dirID) == "" {
		dirID = in.WorkspaceID
	}
	dir, _, rpcErr := m.resolveAuthorizedTarget(dirID, "")
	if rpcErr != nil {
		return nil, rpcErr
	}
	if m.cfg.OpenIDE == nil {
		return marshalRPCJSON(OpenIDEResult{Supported: false, Source: "none"})
	}
	res, err := m.cfg.OpenIDE(ctx, dir.Path, in.Target, in.InstallIfMissing)
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	return marshalRPCJSON(res)
}

func (m *Manager) handleBrowserOpenURLRPC(ctx context.Context, params json.RawMessage) (json.RawMessage, *RPCError) {
	var in struct {
		URL string `json:"url"`
	}
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	trimmed := strings.TrimSpace(in.URL)
	if !validConnectorBrowserURL(trimmed) {
		return nil, &RPCError{Code: "invalid_request", Message: "valid http or https URL is required"}
	}
	if m.cfg.OpenBrowserURL == nil {
		return marshalRPCJSON(map[string]bool{"opened": false})
	}
	opened, err := m.cfg.OpenBrowserURL(ctx, trimmed)
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	return marshalRPCJSON(map[string]bool{"opened": opened})
}

func (m *Manager) handleBrowserConfigureRPC(params json.RawMessage) (json.RawMessage, *RPCError) {
	var in struct {
		Mode string `json:"mode"`
	}
	if err := unmarshalOptionalJSON(params, &in); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	mode := strings.TrimSpace(in.Mode)
	if _, err := m.SetBrowserMode("", mode); err != nil {
		return nil, &RPCError{Code: "invalid_request", Message: err.Error()}
	}
	return marshalRPCJSON(map[string]string{"mode": mode})
}

func validConnectorBrowserURL(raw string) bool {
	if raw == "" || strings.ContainsAny(raw, "\r\n\x00") {
		return false
	}
	parsed, err := url.Parse(raw)
	return err == nil && parsed != nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != ""
}
