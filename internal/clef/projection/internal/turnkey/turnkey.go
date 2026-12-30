package turnkey

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

const (
	workerDigestHexChars = 24
	coordTokenHexBytes   = 12
)

type domainGate struct {
	ch   chan struct{}
	refs int
}

type DomainGates struct {
	mu    sync.Mutex
	gates map[string]*domainGate
}

func (d *DomainGates) Acquire(ctx context.Context, projectID, host string) (func(), error) {
	key := projectID + "\x00" + host
	d.mu.Lock()
	if d.gates == nil {
		d.gates = make(map[string]*domainGate)
	}
	gate := d.gates[key]
	if gate == nil {
		gate = &domainGate{ch: make(chan struct{}, 1)}
		d.gates[key] = gate
	}
	gate.refs++
	d.mu.Unlock()

	select {
	case gate.ch <- struct{}{}:
		return func() {
			<-gate.ch
			d.release(key, gate)
		}, nil
	case <-ctx.Done():
		d.release(key, gate)
		return nil, ctx.Err()
	}
}

func (d *DomainGates) release(key string, gate *domainGate) {
	d.mu.Lock()
	defer d.mu.Unlock()
	gate.refs--
	if gate.refs <= 0 && d.gates[key] == gate {
		delete(d.gates, key)
	}
}

func IsCodexBackgroundAssetHost(rawHost string) bool {
	host := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(rawHost)), ".")
	region, ok := strings.CutPrefix(host, "sdmntpr")
	if !ok {
		return false
	}
	region, ok = strings.CutSuffix(region, ".oaiusercontent.com")
	if !ok || region == "" || strings.Contains(region, ".") {
		return false
	}
	for i := range len(region) {
		ch := region[i]
		isLower := ch >= 'a' && ch <= 'z'
		isDigit := ch >= '0' && ch <= '9'
		if !isLower && !isDigit && ch != '-' {
			return false
		}
	}
	return true
}

func CheckCodexSandboxAuthReady(profileHome string, envOverlay map[string]string) (string, bool) {
	if strings.TrimSpace(envOverlay["SOLIR_MAAS_API_KEY"]) != "" {
		return "", true
	}
	if strings.TrimSpace(envOverlay["OPENAI_API_KEY"]) != "" {
		return "", true
	}
	if strings.TrimSpace(envOverlay["CODEX_HOME"]) != "" {
		return "", true
	}
	authPath := filepath.Join(profileHome, ".codex", "auth.json")
	if info, err := os.Stat(authPath); err == nil && !info.IsDir() && info.Size() > 0 {
		return "", true
	}
	msg := fmt.Sprintf(
		"Codex is not signed in inside the Solir sandbox yet. Open Settings -> Safety & Isolation and import host Codex auth, configure a Model Provider, or run:\nHOME=%q codex login",
		profileHome,
	)
	return msg, false
}

func EphemeralGrantForTool(toolID, runDir string, envOverlay map[string]string) string {
	if !strings.EqualFold(strings.TrimSpace(toolID), "codex") {
		return runDir
	}
	delete(envOverlay, "SOLIR_EPHEMERAL_RUN_DIR")
	delete(envOverlay, "SOLIR_CODEX_MCP_CONFIG")
	return ""
}

func WorkerHomeScope(envOverlay map[string]string) string {
	home := envOverlay["CODEX_HOME"]
	digest := workerEnvDigest(envOverlay)
	if digest == "" {
		return home
	}
	return home + "|" + digest
}

func workerEnvDigest(env map[string]string) string {
	if len(env) == 0 {
		return ""
	}
	keys := make([]string, 0, len(env))
	for k := range env {
		if k == "SOLIR_MAAS_API_KEY" || strings.HasPrefix(k, "SOLIR_TOOL_RELAY_") {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 {
		return ""
	}
	slices.Sort(keys)
	h := sha256.New()
	for _, k := range keys {
		writeHashParts(h, k, env[k])
	}
	return hex.EncodeToString(h.Sum(nil))[:workerDigestHexChars]
}

type IsolationSpec struct {
	ProfileID       string
	CodexHome       string
	CoordSocketPath string
	CoordSessionID  string
	CoordToken      string
	IsMainChat      bool
	ExtraArgs       []string
	GrantSpecs      []string
	PluginToolsRev  uint64
}

func ComputeCodexIsolationKey(spec IsolationSpec) string {
	h := sha256.New()
	writeHashParts(h, "pluginToolsRev", fmt.Sprint(spec.PluginToolsRev))
	writeHashParts(h, "profile", spec.ProfileID)
	writeHashParts(h, "codexHome", spec.CodexHome)
	writeHashParts(h, "coordSock", spec.CoordSocketPath)
	writeHashParts(h, "coordSess", spec.CoordSessionID)
	if spec.CoordToken != "" {
		tokSum := sha256.Sum256([]byte(spec.CoordToken))
		writeHashParts(h, "coordTok", hex.EncodeToString(tokSum[:coordTokenHexBytes]))
	}
	writeHashParts(h, "readOnly", fmt.Sprintf("%t", spec.IsMainChat))
	for _, arg := range spec.ExtraArgs {
		writeHashParts(h, "arg", arg)
	}
	sortedGrants := slices.Clone(spec.GrantSpecs)
	slices.Sort(sortedGrants)
	for _, gp := range sortedGrants {
		writeHashParts(h, "grant", gp)
	}
	return hex.EncodeToString(h.Sum(nil))[:workerDigestHexChars]
}

func writeHashParts(h interface{ Write([]byte) (int, error) }, k, v string) {
	if _, err := h.Write([]byte(k + "=" + v + "\n")); err != nil {
		slog.Debug("codex worker key hash write failed", "err", err)
	}
}
