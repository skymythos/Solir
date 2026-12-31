package agentio

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"log/slog"
	"os"
	"strings"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	workerBufferSize = 64 * 1024
	MaxScanLineBytes = 10 << 20
	DefaultStderrCap = 8192
	MaxPendingCalls  = 256
)

func newLineScanner(r io.Reader, limit int) *bufio.Scanner {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, workerBufferSize), limit)
	return sc
}

func ScanJSONObjects[T string | []byte](r io.Reader, limit int, dispatch func(T)) error {
	sc := newLineScanner(r, limit)
	for sc.Scan() {
		if line := bytes.TrimSpace(sc.Bytes()); len(line) > 0 && line[0] == '{' {
			dispatch(T(line))
		}
	}
	return sc.Err()
}

func Close(c io.Closer, label string) {
	if c == nil {
		return
	}
	err := c.Close()
	if err == nil || errors.Is(err, io.EOF) || errors.Is(err, os.ErrClosed) {
		return
	}
	slog.Debug("adapter close resource failed", "resource", label, "err", err)
}

func runCleanup(prepared *sandbox.PreparedCmd) {
	if prepared == nil || prepared.Cleanup == nil {
		return
	}
	prepared.Cleanup()
}

type Stderr struct {
	mu    sync.Mutex
	lines []string
	size  int
	limit int
}

func NewStderr(limit int) *Stderr {
	if limit <= 0 {
		limit = DefaultStderrCap
	}
	return &Stderr{limit: limit}
}

func (r *Stderr) AppendLine(line string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines = append(r.lines, line)
	r.size += len(line) + 1
	for r.size > r.limit && len(r.lines) > 1 {
		r.size -= len(r.lines[0]) + 1
		r.lines = r.lines[1:]
	}
}

func (r *Stderr) Text() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return strings.TrimSpace(strings.Join(r.lines, "\n"))
}

func DrainStderr(r io.Reader, getScrub func() func(string) string, ring *Stderr) {
	sc := newLineScanner(r, MaxScanLineBytes)
	for sc.Scan() {
		raw := sc.Text()
		scrub := getScrub()
		clean := scrub(raw)
		if strings.TrimSpace(clean) == "" {
			continue
		}
		ring.AppendLine(clean)
		slog.Debug("adapter stderr", "line", clean)
	}
	if err := sc.Err(); err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, os.ErrClosed) {
		slog.Debug("adapter stderr scan stopped", "err", err)
	}
}
