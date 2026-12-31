package agentio

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"sync"
	"testing"
)

func TestRPCCancelThenLateReply(t *testing.T) {
	r, stdin := io.Pipe()
	t.Cleanup(func() { Close(r, "reader"); Close(stdin, "writer") })
	w := NewClient("test", stdin)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	errCh := make(chan error, 1)
	go func() { _, err := w.Call(ctx, "turn/start", nil); errCh <- err }()
	var req struct{ ID int64 }
	if err := json.NewDecoder(r).Decode(&req); err != nil {
		t.Fatal(err)
	}
	cancel()
	if err := <-errCh; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if len(w.pending) != 0 {
		t.Fatal("cancel left a pending request")
	}
	w.resolvePending(strconv.FormatInt(req.ID, 10), Envelope{})
	if err := stdin.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Call(t.Context(), "closed", nil); !errors.Is(err, io.ErrClosedPipe) || len(w.pending) != 0 {
		t.Fatalf("write failure %v pending %d", err, len(w.pending))
	}
}

func TestRPCExitDuringRegistration(t *testing.T) {
	w := NewClient("test", nil)
	var wg sync.WaitGroup
	for i := range MaxPendingCalls {
		wg.Go(func() {
			ch := make(rpcResponse, 1)
			if err := w.reserve(strconv.Itoa(i), ch); err != nil {
				if !w.broken.Load() {
					t.Error(err)
				}
				return
			}
			if rep := <-ch; !errors.Is(rep.Err, io.EOF) {
				t.Error(rep.Err)
			}
		})
	}
	w.FailPending(io.EOF)
	wg.Wait()
	if err := w.reserve("late", make(rpcResponse, 1)); err == nil || len(w.pending) > 0 {
		t.Fatalf("closed worker err %v pending %d", err, len(w.pending))
	}
}

func TestRPCConcurrentStop(t *testing.T) {
	r, stdin := io.Pipe()
	defer Close(r, "reader")
	client := NewClient("worker", stdin)
	calls := make(chan struct{}, 4)
	client.cancel = func() { calls <- struct{}{} }
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(client.Stop)
	}
	wg.Wait()
	if !client.Broken() || len(calls) != 1 {
		t.Fatalf("cancelled %d times", len(calls))
	}
	if _, err := client.Call(t.Context(), "late", nil); err == nil || client.Pending() != 0 {
		t.Fatal("closed client accepted a new request")
	}
}
