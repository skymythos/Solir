package sandbox

import (
	"io"
	"sync"
	"testing"
)

func TestOutputLimitDrainsConcurrentStreams(t *testing.T) {
	output := NewOutputBuffer(7)
	var group sync.WaitGroup
	for range 10 {
		group.Go(func() {
			if n, err := io.WriteString(output, "data"); n != 4 || err != nil {
				t.Errorf("write %d, %v", n, err)
			}
			if len(output.String()) > 7 {
				t.Error("exceeded limit")
			}
		})
	}
	group.Wait()
	if got := output.String(); got != "datadat" {
		t.Fatalf("bounded output %q", got)
	}
	if got := CommandSessionID("script", "a/b.. c_9"); got != "script-a-b---c_9" {
		t.Fatal(got)
	}
}
