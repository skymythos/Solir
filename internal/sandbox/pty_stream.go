package sandbox

import (
	"errors"
	"io"
	"log/slog"
	"os"
	"time"
)

const ptyReadCapacity = 64

func (m *PTYManager) startSessionLoops(sess *ptySession) {
	rawCh := make(chan []byte, ptyReadCapacity)
	m.wg.Go(func() {
		defer close(rawCh)
		m.readLoop(sess, rawCh)
	})
	m.wg.Go(func() {
		defer close(sess.readDone)
		m.emitLoop(sess, rawCh)
	})
	m.wg.Go(func() {
		defer close(sess.waitDone)
		m.waitLoop(sess)
	})
}

func (m *PTYManager) readLoop(sess *ptySession, rawCh chan<- []byte) {
	buf := make([]byte, ptyReadBufBytes)
	for {
		n, err := sess.ptmx.Read(buf)
		if n > 0 {
			chunk := make([]byte, n)
			copy(chunk, buf[:n])
			rawCh <- chunk
		}
		if err != nil {
			if !errors.Is(err, io.EOF) && !errors.Is(err, os.ErrClosed) {
				slog.Debug("pty read loop ended", "sessionId", sess.id, "err", err)
			}
			return
		}
	}
}

func (m *PTYManager) emitLoop(sess *ptySession, rawCh <-chan []byte) {
	var carry []byte
	var flushCh <-chan time.Time
	var timer *time.Timer
	for {
		select {
		case chunk, ok := <-rawCh:
			if !ok {
				stopScrubTimer(timer)
				m.flushPTYChunk(sess, carry)
				return
			}
			stopScrubTimer(timer)
			flushCh = nil
			carry = m.emitScrubbed(sess, carry, chunk)
			if len(carry) > 0 {
				timer, flushCh = armScrubTimer(timer)
			}
		case <-flushCh:
			flushCh = nil
			m.flushPTYChunk(sess, carry)
			carry = nil
		}
	}
}

func armScrubTimer(timer *time.Timer) (*time.Timer, <-chan time.Time) {
	if timer == nil {
		t := time.NewTimer(ptyScrubFlush)
		return t, t.C
	}
	timer.Reset(ptyScrubFlush)
	return timer, timer.C
}

func stopScrubTimer(timer *time.Timer) {
	if timer == nil {
		return
	}
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
}

func (m *PTYManager) emitScrubbed(sess *ptySession, carry, chunk []byte) []byte {
	combined := make([]byte, 0, len(carry)+len(chunk))
	combined = append(combined, carry...)
	combined = append(combined, chunk...)
	if m.scrub != nil {
		combined = m.scrub(combined)
	}
	hold := m.trailingSecretPrefixLen(combined)
	emitLen := len(combined) - hold
	if emitLen > 0 && m.onOutput != nil {
		m.onOutput(sess.id, sess.outputProfile(), combined[:emitLen])
	}
	if hold == 0 {
		return nil
	}
	nextCarry := make([]byte, hold)
	copy(nextCarry, combined[emitLen:])
	return nextCarry
}

func (m *PTYManager) flushPTYChunk(sess *ptySession, carry []byte) {
	if len(carry) == 0 {
		return
	}
	out := carry
	if m.scrub != nil {
		out = m.scrub(out)
	}
	if len(out) > 0 && m.onOutput != nil {
		m.onOutput(sess.id, sess.outputProfile(), out)
	}
}

func (m *PTYManager) trailingSecretPrefixLen(data []byte) int {
	if m.secrets == nil || len(data) == 0 {
		return 0
	}
	best := 0
	for _, sec := range m.secrets() {
		if n := matchTrailingPrefix(data, []byte(sec)); n > best {
			best = n
		}
	}
	return best
}

func matchTrailingPrefix(data, secret []byte) int {
	if len(secret) <= 1 || len(data) == 0 {
		return 0
	}
	maxCheck := min(len(secret)-1, len(data))
	for k := maxCheck; k >= 1; k-- {
		if equalBytes(data[len(data)-k:], secret[:k]) {
			return k
		}
	}
	return 0
}

func equalBytes(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func (m *PTYManager) waitLoop(sess *ptySession) {
	if err := sess.cmd.Wait(); err != nil {
		slog.Debug("pty process exited", "sessionId", sess.id, "err", err)
	}
	sess.running.Store(false)
	timer := time.NewTimer(ptyDrainWait)
	select {
	case <-sess.readDone:
		timer.Stop()
	case <-timer.C:
		sess.closePTMX()
		<-sess.readDone
	}
	sess.closePTMX()
	if sess.cleanup != nil {
		sess.cleanup()
	}
	m.removeLocal(sess.id)
	if m.onExit != nil {
		m.onExit(sess.id, sess.outputProfile())
	}
}
