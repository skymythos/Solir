package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef"
)

func TestRuntimeDrainParentControl(t *testing.T) {
	input, sender := io.Pipe()
	output, writer := io.Pipe()
	defer func() { _ = input.Close() }()
	defer func() { _ = output.Close() }()
	defer func() { _ = writer.Close() }()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var mu sync.Mutex
	go watchParentControlStream(bufio.NewReader(input), &clef.Gateway{}, cancel, &mu, writer)
	lines := json.NewDecoder(output)
	if _, err := fmt.Fprintln(sender, "{\"op\":\"runtime.drain\",\"id\":0}\n{\"op\":\"runtime.drain\",\"id\":-1}"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []uint64{1, 1, ^uint64(0)} {
		if err := json.NewEncoder(sender).Encode(parentControlMessage{Op: hostRuntimeDrain, ID: id}); err != nil {
			t.Fatal(err)
		}
		var receipt runtimeDrainReceipt
		if err := lines.Decode(&receipt); err != nil {
			t.Fatal(err)
		}
		if receipt != (runtimeDrainReceipt{Op: hostRuntimeDrain, ID: id, Ready: true}) || ctx.Err() != nil {
			t.Fatalf("unexpected receipt or early shutdown: %+v %v", receipt, ctx.Err())
		}
	}
	if err := sender.Close(); err != nil {
		t.Fatal(err)
	}
	<-ctx.Done()
}

func TestRuntimeDrainFollowsReadyBanner(t *testing.T) {
	t.Setenv("SOLIR_HOME", t.TempDir())
	dir, err := os.MkdirTemp("/tmp", "solird-drain-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.RemoveAll(dir) }()
	socket := filepath.Join(dir, "daemon.sock")
	input, sender := io.Pipe()
	output, writer := io.Pipe()
	defer func() { _ = sender.Close() }()
	defer func() { _ = output.Close() }()
	done := make(chan error, 1)
	go func() {
		defer func() { _ = input.Close() }()
		defer func() { _ = writer.Close() }()
		done <- runDaemon(socket, true, input, writer)
	}()
	const frames = `{"bootSecret":"test-drain"}
{"op":"runtime.drain","id":7}
`
	if _, err := io.WriteString(sender, frames); err != nil {
		t.Fatal(err)
	}
	lines := json.NewDecoder(output)
	var banner readyBanner
	if err := lines.Decode(&banner); err != nil || !banner.Ready || banner.Socket != socket {
		t.Fatalf("first frame was not a ready banner: %+v %v", banner, err)
	}
	var receipt runtimeDrainReceipt
	if err := lines.Decode(&receipt); err != nil || receipt.Op != hostRuntimeDrain || receipt.ID != 7 || !receipt.Ready {
		t.Fatalf("lost buffered drain request: %+v %v", receipt, err)
	}
	if _, err := os.Stat(socket); err != nil {
		t.Fatalf("drain stopped the daemon: %v", err)
	}
	if err := sender.Close(); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
