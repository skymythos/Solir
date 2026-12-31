package adapters

import (
	"errors"
	"io"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

func TestRPCPromptOrderAndOverload(t *testing.T) {
	w := agentio.NewClient("test", &acpReverseWire{})
	queue := agentio.NewBoundedQueue[acpQueuedItem](2)
	if _, err := w.SendRequest(1, "prompt", nil, acpPromptDelivery{queue}); err != nil {
		t.Fatal(err)
	}
	if _, err := w.SendRequest(1, "duplicate", nil, acpPromptDelivery{queue}); err == nil {
		t.Fatal("duplicate replaced the prompt")
	}
	route := func(env agentio.Envelope) { queue.Push(acpQueuedItem{env: env}, false) }
	w.DispatchRPC([]byte("{\"id\":1,\"method\":\"session/update\"}"), route)
	w.DispatchRPC([]byte("{\"id\":\"1\",\"result\":true}"), route)
	w.DispatchRPC([]byte("{\"id\":1,\"result\":false}"), route)
	first, _, err := queue.Pop(t.Context())
	if err != nil || first.env.Method != "session/update" {
		t.Fatalf("first %v %v", first, err)
	}
	last, _, err := queue.Pop(t.Context())
	if err != nil || !last.isPromptDone || string(last.promptReply.Result) != "true" {
		t.Fatalf("last %v %v", last, err)
	}
	for i := range agentio.MaxPendingCalls {
		if _, err := w.SendRequest(int64(i), "prompt", nil, acpPromptDelivery{queue}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := w.Call(t.Context(), "overload", nil); !errors.Is(err, ErrRPCOverload) {
		t.Fatal(err)
	}
	w.FailPending(io.EOF)
	if _, _, err := queue.Pop(t.Context()); !errors.Is(err, io.EOF) {
		t.Fatal(err)
	}
}
