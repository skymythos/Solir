package remote

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type stagedSSHCreds struct {
	knownHostsPath string
	identityPath   string
	stageDir       string
}

func (s *stagedSSHCreds) cleanup() {
	if s == nil || s.stageDir == "" {
		return
	}
	if err := os.RemoveAll(s.stageDir); err != nil {
		return
	}
}

func stageProtectedSSHCreds(
	runDir, hostID, userHome, knownHostsPath, identityPath string,
) (*stagedSSHCreds, error) {
	out := &stagedSSHCreds{
		knownHostsPath: knownHostsPath,
		identityPath:   identityPath,
	}
	needKnown := knownHostsPath != "" && sandbox.ValidateGrantPath(knownHostsPath, userHome) != nil
	needIdent := identityPath != "" && sandbox.ValidateGrantPath(identityPath, userHome) != nil
	if !needKnown && !needIdent {
		return out, nil
	}
	stageDir := filepath.Join(runDir, fmt.Sprintf("ssh-stage-%s", sanitizeHostIDSegment(hostID)))
	if err := os.MkdirAll(stageDir, 0o700); err != nil {
		return nil, fmt.Errorf("create ssh credential stage dir: %w", err)
	}
	out.stageDir = stageDir
	if needKnown {
		staged, err := copyStagedSSHFile(knownHostsPath, filepath.Join(stageDir, "known_hosts"))
		if err != nil {
			out.cleanup()
			return nil, fmt.Errorf("stage known_hosts: %w", err)
		}
		out.knownHostsPath = staged
	}
	if needIdent {
		staged, err := copyStagedSSHFile(identityPath, filepath.Join(stageDir, "identity"))
		if err != nil {
			out.cleanup()
			return nil, fmt.Errorf("stage identity key: %w", err)
		}
		out.identityPath = staged
	}
	return out, nil
}

func copyStagedSSHFile(srcPath, dstPath string) (string, error) {
	raw, err := os.ReadFile(srcPath)
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(dstPath, raw, 0o600); err != nil {
		return "", err
	}
	return dstPath, nil
}
