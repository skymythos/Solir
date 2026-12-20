package projects

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"

	"github.com/SkyMythos-ai/skybot/internal/localenv"
)

const maxOutputBytes = 256 * 1024

var autoCLIOrder = []string{"claude", "codex", "agy", "qwen"}

// ResolveCLI picks the requested local coding CLI (or first available for "auto") and honors SKYBOT_CLI_OVERRIDE_<ID>.
func ResolveCLI(ctx context.Context, userHome, cliID string) (resolvedID string, binPath string, err error) {
	cliID = strings.TrimSpace(strings.ToLower(cliID))
	candidates := autoCLIOrder
	if cliID != "" && cliID != "auto" {
		candidates = []string{cliID}
	}

	for _, id := range candidates {
		if p := resolveExplicitEnvCLIPath(id); p != "" {
			return id, p, nil
		}
		if bin := localenv.ResolveCLIPath(userHome, id); bin != "" {
			return id, bin, nil
		}
	}
	if cliID == "" || cliID == "auto" {
		return "", "", errors.New("no local CLI found (claude / codex / agy / qwen)")
	}
	return cliID, "", fmt.Errorf("local %s CLI not found", cliID)
}

// RunLocalCLI executes one local coding CLI non-interactively inside workDir and streams output chunks.
func RunLocalCLI(ctx context.Context, cliID, binPath, workDir, prompt string, envMap map[string]string, onChunk func(string)) (exitCode int, fullOutput string, err error) {
	binPath = strings.TrimSpace(binPath)
	if binPath == "" {
		return 1, "", errors.New("cli executable path is empty")
	}
	cmd := buildLocalCLICmd(cliID, binPath, workDir, prompt, envMap)

	stdout, stderr, err := startLocalCLICmd(cliID, cmd)
	if err != nil {
		return 1, "", err
	}

	buf := &boundedChunkBuffer{onChunk: onChunk}
	var wg sync.WaitGroup
	wg.Add(2)
	go drainLocalCLIStream(&wg, stdout, buf.append)
	go drainLocalCLIStream(&wg, stderr, buf.append)

	waitCh := make(chan error, 1)
	go func() {
		wg.Wait()
		waitCh <- cmd.Wait()
	}()

	return awaitLocalCLICmd(ctx, cmd, waitCh, buf.text)
}

func buildLocalCLICmd(cliID, binPath, workDir, prompt string, envMap map[string]string) *exec.Cmd {
	cmd := exec.Command(binPath, cliArgs(cliID, prompt)...)
	if workDir != "" {
		cmd.Dir = workDir
	}
	env := append([]string(nil), os.Environ()...)
	for k, v := range envMap {
		env = setEnvPair(env, k, v)
	}
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return cmd
}

func startLocalCLICmd(cliID string, cmd *exec.Cmd) (stdout, stderr io.ReadCloser, err error) {
	stdout, err = cmd.StdoutPipe()
	if err != nil {
		return nil, nil, err
	}
	stderr, err = cmd.StderrPipe()
	if err != nil {
		return nil, nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, nil, fmt.Errorf("failed to start %s: %w", cliID, err)
	}
	return stdout, stderr, nil
}

type boundedChunkBuffer struct {
	mu      sync.Mutex
	buf     strings.Builder
	onChunk func(string)
}

func (b *boundedChunkBuffer) append(chunk string) {
	if chunk == "" {
		return
	}
	b.mu.Lock()
	if b.buf.Len() < maxOutputBytes {
		rem := maxOutputBytes - b.buf.Len()
		if len(chunk) > rem {
			b.buf.WriteString(chunk[:rem])
		} else {
			b.buf.WriteString(chunk)
		}
	}
	b.mu.Unlock()
	if b.onChunk != nil {
		b.onChunk(chunk)
	}
}

func (b *boundedChunkBuffer) text() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func drainLocalCLIStream(wg *sync.WaitGroup, r io.Reader, onChunk func(string)) {
	defer wg.Done()
	reader := bufio.NewReaderSize(r, 8192)
	buf := make([]byte, 4096)
	for {
		n, rErr := reader.Read(buf)
		if n > 0 {
			onChunk(string(buf[:n]))
		}
		if rErr != nil {
			return
		}
	}
}

func awaitLocalCLICmd(ctx context.Context, cmd *exec.Cmd, waitCh <-chan error, readOutput func() string) (int, string, error) {
	select {
	case wErr := <-waitCh:
		txt := readOutput()
		if wErr != nil {
			if exitErr, ok := errors.AsType[*exec.ExitError](wErr); ok {
				return exitErr.ExitCode(), txt, wErr
			}
			return 1, txt, wErr
		}
		return 0, txt, nil
	case <-ctx.Done():
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		}
		if wErr := <-waitCh; wErr != nil && ctx.Err() == nil {
			return 130, readOutput(), wErr
		}
		return 130, readOutput(), ctx.Err()
	}
}

func cliArgs(cliID, prompt string) []string {
	switch cliID {
	case "claude":
		return []string{"-p", prompt, "--output-format", "text"}
	case "codex":
		return []string{"exec", "--skip-git-repo-check", "-s", "workspace-write", prompt}
	case "agy", "qwen":
		return []string{"-p", prompt}
	default:
		return []string{"-p", prompt}
	}
}

func resolveExplicitEnvCLIPath(cliID string) string {
	upper := strings.ToUpper(cliID)
	for _, key := range []string{"SOLIR_" + upper + "_BIN", "SKYBOT_CLI_OVERRIDE_" + upper} {
		p := strings.TrimSpace(os.Getenv(key))
		if p == "" {
			continue
		}
		info, err := os.Stat(p)
		if err == nil && !info.IsDir() && info.Mode()&0o111 != 0 {
			return p
		}
	}
	return ""
}

func setEnvPair(env []string, key, val string) []string {
	prefix := key + "="
	for i, item := range env {
		if strings.HasPrefix(item, prefix) {
			env[i] = prefix + val
			return env
		}
	}
	return append(env, prefix+val)
}
