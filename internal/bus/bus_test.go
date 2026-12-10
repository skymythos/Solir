package bus

import (
	"bytes"
	"testing"
)

func TestBinaryFrameCodecRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	wantPayload := []byte{0x0a, 0x05, 's', 'o', 'l', 'i', 'r'}
	if err := EncodeFrame(&buf, FrameKindRPCReq, wantPayload); err != nil {
		t.Fatalf("EncodeFrame: %v", err)
	}
	if buf.Len() != 5+len(wantPayload) {
		t.Fatalf("unexpected encoded frame length %d", buf.Len())
	}
	kind, got, err := DecodeFrame(&buf)
	if err != nil {
		t.Fatalf("DecodeFrame: %v", err)
	}
	if kind != FrameKindRPCReq || !bytes.Equal(got, wantPayload) {
		t.Fatalf("decoded mismatch: kind=%v payload=%x", kind, got)
	}
}

func TestBinaryChunkRoundTrip(t *testing.T) {
	raw := []byte{0xde, 0xad, 0xbe, 0xef}
	enc, err := EncodeBinaryChunk("sha256:abc", raw)
	if err != nil {
		t.Fatalf("EncodeBinaryChunk: %v", err)
	}
	id, got, err := DecodeBinaryChunk(enc)
	if err != nil {
		t.Fatalf("DecodeBinaryChunk: %v", err)
	}
	if id != "sha256:abc" || !bytes.Equal(got, raw) {
		t.Fatalf("unexpected chunk: id=%q bytes=%x", id, got)
	}
}

func TestEventBusMonotonicPublishAndTopicReplay(t *testing.T) {
	eb := NewEventBus(4)
	ch, unsub := eb.Subscribe()
	defer unsub()

	e1 := eb.PublishProtoSync(1, 2, "s1", []byte("one"))
	e2 := eb.PublishProtoSync(2, 7, "s1", []byte("two"))
	e3 := eb.PublishProtoSync(1, 3, "s2", []byte("three"))

	if e1.Seq != 1 || e2.Seq != 1 || e3.Seq != 2 {
		t.Fatalf("expected independent per-topic monotonic seqs (1,1,2), got %d %d %d", e1.Seq, e2.Seq, e3.Seq)
	}
	got := <-ch
	if got.Seq != e1.Seq || got.Topic != 1 {
		t.Fatalf("expected live topic=1 seq=%d, got topic=%d seq=%d", e1.Seq, got.Topic, got.Seq)
	}
	replayed, ok := eb.ReplayTopicSince(1, eb.PublicationEpoch(), e1.Seq)
	if !ok || len(replayed) != 1 || replayed[0].Seq != e3.Seq {
		t.Fatalf("expected single topic=1 replay seq=%d, got ok=%v %+v", e3.Seq, ok, replayed)
	}
	if _, ok := eb.ReplayTopicSince(1, eb.PublicationEpoch()-1, 0); ok {
		t.Fatalf("expected epoch mismatch to request snapshot")
	}
	if _, ok := eb.ReplayTopicSince(1, eb.PublicationEpoch(), 99); ok {
		t.Fatalf("expected forward client cursor beyond latest seq to request snapshot")
	}

	for i := 0; i < 10; i++ {
		eb.PublishProtoSync(1, 3, "s1", []byte("flood"))
	}
	t2Replayed, t2OK := eb.ReplayTopicSince(2, eb.PublicationEpoch(), 0)
	if !t2OK || len(t2Replayed) != 1 || t2Replayed[0].Seq != 1 {
		t.Fatalf("topic 1 ring flood evicted topic 2: ok=%v got=%+v", t2OK, t2Replayed)
	}
	if _, ok := eb.ReplayTopicSince(1, eb.PublicationEpoch(), 1); ok {
		t.Fatalf("expected evicted topic 1 cursor to request snapshot")
	}
	if cap(ch) != DefaultSubCap {
		t.Fatalf("expected subscriber buffer %d, got %d", DefaultSubCap, cap(ch))
	}
}

func TestEventBusDefaultCapacitiesAndEpochAdvance(t *testing.T) {
	eb := NewEventBus(0)
	if eb.ringCap != DefaultRingCap {
		t.Fatalf("expected default ring cap %d, got %d", DefaultRingCap, eb.ringCap)
	}
	cur := eb.PublicationEpoch()
	next := eb.EnsureEpochAfter(cur)
	if next <= cur {
		t.Fatalf("expected EnsureEpochAfter(%d) > %d, got %d", cur, cur, next)
	}
}

func FuzzDecodeFrame(f *testing.F) {
	// Valid small frame, empty frame, truncated frame, and malicious 16 MiB fake-length EOF header
	var valid bytes.Buffer
	_ = EncodeFrame(&valid, FrameKindRPCReq, []byte("hello-clef"))
	f.Add(valid.Bytes())
	f.Add([]byte{byte(FrameKindHeartbeat), 0, 0, 0, 0})
	f.Add([]byte{byte(FrameKindRPCReq), 0x01, 0x00, 0x00, 0x00}) // 16 MiB header, 0 payload bytes
	f.Add([]byte{byte(FrameKindRPCReq), 0xFF, 0xFF, 0xFF, 0xFF}) // > MaxFrameBytes
	f.Add([]byte{0x10, 0x00})                                    // truncated header

	f.Fuzz(func(t *testing.T, data []byte) {
		kind, payload, err := DecodeFrame(bytes.NewReader(data))
		if err != nil {
			return
		}
		var round bytes.Buffer
		if encErr := EncodeFrame(&round, kind, payload); encErr != nil {
			t.Fatalf("EncodeFrame failed on decoded frame: %v", encErr)
		}
		k2, p2, decErr := DecodeFrame(&round)
		if decErr != nil || k2 != kind || !bytes.Equal(p2, payload) {
			t.Fatalf("round-trip mismatch: kind=%v/%v err=%v", kind, k2, decErr)
		}
	})
}

func FuzzDecodeBinaryChunk(f *testing.F) {
	chunk, _ := EncodeBinaryChunk("blob-1", []byte{1, 2, 3, 4})
	f.Add(chunk)
	f.Add([]byte{0x00, 0x05, 'a', 'b'})
	f.Add([]byte{0x00})

	f.Fuzz(func(t *testing.T, data []byte) {
		id, raw, err := DecodeBinaryChunk(data)
		if err != nil {
			return
		}
		reEncoded, encErr := EncodeBinaryChunk(id, raw)
		if encErr != nil {
			t.Fatalf("EncodeBinaryChunk failed: %v", encErr)
		}
		if !bytes.Equal(reEncoded, data) {
			t.Fatalf("binary chunk round-trip mismatch")
		}
	})
}

func TestEncodeDecodeFrameAllocs(t *testing.T) {
	payload := bytes.Repeat([]byte("a"), 1024)
	var encodeBuf bytes.Buffer
	encodeBuf.Grow(2048)

	encodeAllocs := testing.AllocsPerRun(200, func() {
		encodeBuf.Reset()
		if err := EncodeFrame(&encodeBuf, FrameKindRPCReq, payload); err != nil {
			t.Fatal(err)
		}
	})
	if encodeAllocs > 1 {
		t.Fatalf("EncodeFrame hot-path alloc regression: got %.2f allocs/op, max 1", encodeAllocs)
	}

	encoded := append([]byte(nil), encodeBuf.Bytes()...)
	var reader bytes.Reader
	decodeAllocs := testing.AllocsPerRun(200, func() {
		reader.Reset(encoded)
		if _, _, err := DecodeFrame(&reader); err != nil {
			t.Fatal(err)
		}
	})
	if decodeAllocs > 2 {
		t.Fatalf("DecodeFrame hot-path alloc regression: got %.2f allocs/op, max 2", decodeAllocs)
	}
}
