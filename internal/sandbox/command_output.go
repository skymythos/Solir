package sandbox

import (
	"bytes"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/identifier"
)

type OutputBuffer struct {
	mu  sync.Mutex
	max int
	buf bytes.Buffer
}

func NewOutputBuffer(limit int) *OutputBuffer { return &OutputBuffer{max: limit} }

func (b *OutputBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	total := len(p)
	remaining := b.max - b.buf.Len()
	if remaining <= 0 {
		return total, nil
	}
	if len(p) > remaining {
		p = p[:remaining]
	}
	if _, err := b.buf.Write(p); err != nil {
		return 0, err
	}
	return total, nil
}

func (b *OutputBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func CommandSessionID(kind, id string) string {
	return identifier.Segment(kind+"-"+id, '-')
}
