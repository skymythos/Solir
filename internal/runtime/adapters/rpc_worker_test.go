package adapters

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
	t.Cleanup(func() { closeQuietly(r, "reader"); closeQuietly(stdin, "writer") })
	w := newRPCWorker("test", stdin)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	errCh := make(chan error, 1)
	go func() { _, err := w.call(ctx, "turn/start", nil); errCh <- err }()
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
	w.resolvePending(strconv.FormatInt(req.ID, 10), jsonRPCEnvelope{})
	if err := stdin.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := w.call(t.Context(), "closed", nil); !errors.Is(err, io.ErrClosedPipe) || len(w.pending) != 0 {
		t.Fatalf("write failure %v pending %d", err, len(w.pending))
	}
}

func TestRPCPromptOrderAndOverload(t *testing.T) {
	w := newRPCWorker("test", nil)
	queue := newBoundedQueue[acpQueuedItem](2)
	if err := w.reserve("1", acpPromptDelivery{queue}); err != nil {
		t.Fatal(err)
	}
	if err := w.reserve("1", make(rpcResponse, 1)); err == nil {
		t.Fatal("duplicate replaced the prompt")
	}
	route := func(env jsonRPCEnvelope) { queue.push(acpQueuedItem{env: env}, false) }
	w.dispatchRPC([]byte("{\"id\":1,\"method\":\"session/update\"}"), route)
	w.dispatchRPC([]byte("{\"id\":\"1\",\"result\":true}"), route)
	w.dispatchRPC([]byte("{\"id\":1,\"result\":false}"), route)
	first, _, err := queue.pop(t.Context())
	if err != nil || first.env.Method != "session/update" {
		t.Fatalf("first %v %v", first, err)
	}
	last, _, err := queue.pop(t.Context())
	if err != nil || !last.isPromptDone || string(last.promptReply.result) != "true" {
		t.Fatalf("last %v %v", last, err)
	}
	for i := range maxPendingRPCCalls {
		if err := w.reserve(strconv.Itoa(i), acpPromptDelivery{queue}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := w.call(t.Context(), "overload", nil); !errors.Is(err, ErrRPCOverload) {
		t.Fatal(err)
	}
	w.failPending(io.EOF)
	if _, _, err := queue.pop(t.Context()); !errors.Is(err, io.EOF) {
		t.Fatal(err)
	}
}

func TestRPCExitDuringRegistration(t *testing.T) {
	w := newRPCWorker("test", nil)
	var wg sync.WaitGroup
	for i := range maxPendingRPCCalls {
		wg.Go(func() {
			ch := make(rpcResponse, 1)
			if err := w.reserve(strconv.Itoa(i), ch); err != nil {
				if !w.broken.Load() {
					t.Error(err)
				}
				return
			}
			if rep := <-ch; !errors.Is(rep.err, io.EOF) {
				t.Error(rep.err)
			}
		})
	}
	w.failPending(io.EOF)
	wg.Wait()
	if err := w.reserve("late", make(rpcResponse, 1)); err == nil || len(w.pending) > 0 {
		t.Fatalf("closed worker err %v pending %d", err, len(w.pending))
	}
}
