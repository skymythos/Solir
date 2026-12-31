package adapters

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

func TestCodexImageEvents(t *testing.T) {
	var raw bytes.Buffer
	if err := png.Encode(&raw, image.NewRGBA(image.Rect(0, 0, 10, 5))); err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	dir := filepath.Join(home, "generated_images", "thread-1")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "out.png")
	if err := os.WriteFile(path, raw.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "symlink.png")
	if err := os.Symlink("out.png", link); err != nil {
		t.Fatal(err)
	}
	var events []CanonicalEvent
	parsed := &parsedTurnRequest{imageProvider: ImageResults{}, generatedImageHome: home, sink: func(ev CanonicalEvent) { events = append(events, ev) }, scrub: func(s string) string { return strings.ReplaceAll(s, "secret", "...") }}
	item := &codexItemPayload{ID: "x", Type: "imageGeneration", SavedPath: path, RevisedPrompt: "secret"}
	params, err := json.Marshal(codexItemParams{ThreadID: "thread-1", TurnID: "turn-1", Item: item})
	if err != nil {
		t.Fatal(err)
	}
	state := &codexTurnState{images: codexTurnImages{threadID: "thread-1", turnID: "turn-1"}}
	handleCodexItemEvent("item/started", params, parsed, state)
	handleCodexItemEvent("item/completed", params, parsed, state)
	if len(events) != 2 || events[0].Kind != EventToolCall || events[1].Kind != EventToolCompleted || events[1].Text != "..." || !bytes.Equal(events[1].ToolAttachment, raw.Bytes()) {
		t.Fatalf("unexpected image sequence %v", events)
	}
	for _, target := range []struct{ thread, path string }{{"thread-2", path}, {"../thread-1", path}, {"thread-1", link}, {"thread-1", home}} {
		if data := savedImage(home, target.thread, target.path); len(data) > 0 {
			t.Fatal("accepted invalid path", target)
		}
	}
	item.SavedPath = ""
	item.Result = json.RawMessage("\"" + base64.StdEncoding.EncodeToString(raw.Bytes()) + "\"")
	if !bytes.Equal((ImageResults{}).GeneratedImage(state.images.data("", item)), raw.Bytes()) {
		t.Fatal("missing inline image")
	}
	item.Result = json.RawMessage("\"YWJj\"")
	if (ImageResults{}).GeneratedImage(state.images.data("", item)) != nil {
		t.Fatal("accepted non-image")
	}
}

func testImageData(t *testing.T) (string, []byte) {
	t.Helper()
	var raw bytes.Buffer
	if err := png.Encode(&raw, image.NewRGBA(image.Rect(0, 0, 6, 8))); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(raw.Bytes()), raw.Bytes()
}

func TestCodexImageOrigins(t *testing.T) {
	const url = `{"threadId":"thread","turnId":"turn","item":{"id":"img","type":"image_generation_call","status":"completed","result":"YWJj","revised_prompt":"text","savedPath":"/outside","fileId":"foreign","encrypted_content":"hidden"}}`
	item := codexRawImage(json.RawMessage(url))
	if item == nil || item.Item.SavedPath != "" || item.Item.FileID != "" || item.Item.RevisedPrompt != "text" {
		t.Fatal("wrong raw response projection")
	}
	for _, change := range [][2]string{{"image_generation_call", "message"}, {`"turn"`, `""`}, {`"thread"`, `""`}, {`"img"`, `""`}, {"completed", "failed"}, {"YWJj", ""}} {
		if codexRawImage(json.RawMessage(strings.Replace(url, change[0], change[1], 1))) != nil {
			t.Fatal("accepted invalid image", change)
		}
	}
}

func TestCodexImageOrdering(t *testing.T) {
	encoded, data := testImageData(t)
	for _, rawFirst := range []bool{true, false} {
		t.Run(map[bool]string{true: "raw_first", false: "display_first"}[rawFirst], func(t *testing.T) {
			turn := &codexActiveTurn{threadID: "thr", turnID: "trn", queue: agentio.NewBoundedQueue[codexQueuedEvent](32)}
			w := &codexWorker{turns: map[string]*codexActiveTurn{"thr": turn}}
			emit := func(method, raw string) {
				w.routeServerEvent(agentio.Envelope{Method: method, Params: json.RawMessage(raw)})
			}
			const rawMethod = "rawResponseItem/completed"
			emit(rawMethod, `{"threadId":"thr","turnId":"trn","item":{"type":"message","content":"image_generation_call"}}`)
			if turn.queue.Len() != 0 {
				t.Fatal("non-image response queued")
			}
			raw := `{"threadId":"thr","turnId":"trn","item":{"type":"image_generation_call","id":"a","status":"completed","result":"` + encoded + `","revised_prompt":"sk-codex-secret"}}`
			standard := `{"threadId":"thr","turnId":"trn","item":{"type":"imageGeneration","id":"a","status":"completed","result":"` + encoded + `","revisedPrompt":"sk-codex-secret"}}`
			emit(rawMethod, strings.Replace(raw, "trn", "old", 1))
			emit(rawMethod, strings.Replace(raw, "thr\"", "other\"", 1))
			emit(rawMethod, strings.Replace(raw, encoded, "YWJj", 1))
			emit("item/completed", strings.Replace(standard, "trn", "old", 1))
			emit("turn/completed", `{"threadId":"thr","turn":{"id":"old","status":"completed"}}`)
			if rawFirst {
				emit(rawMethod, raw)
			}
			emit("item/started", standard)
			emit("item/started", standard)
			emit("item/completed", standard)
			emit(rawMethod, raw)
			emit("turn/completed", `{"threadId":"thr","turn":{"id":"trn","status":"completed","items":[{"type":"imageGeneration","id":"a","status":"completed","result":"`+encoded+`"},{"type":"imageGeneration","id":"b","status":"completed","result":"`+encoded+`"}]}}`)
			turn.queue.CloseWithErr(io.ErrUnexpectedEOF)
			var images []CanonicalEvent
			started, finished := 0, 0
			parsed := &parsedTurnRequest{imageProvider: ImageResults{}, scrub: testSecretScrubber, sink: func(ev CanonicalEvent) {
				switch ev.Kind {
				case EventToolCall:
					started++
				case EventToolCompleted:
					images = append(images, ev)
				case EventTurnCompleted:
					finished++
				}
			}}
			state := &codexTurnState{images: codexTurnImages{threadID: "thr", turnID: "trn"}}
			if _, err := consumeCodexTurnQueue(t.Context(), w, turn, parsed, state); err != nil {
				t.Fatal(err)
			}
			if started != map[bool]int{true: 0, false: 1}[rawFirst] || finished != 1 || len(images) != 2 {
				t.Fatalf("started %d, finished %d, images %d", started, finished, len(images))
			}
			if images[0].BlockID != "a" || images[0].Text != "[REDACTED]" || images[1].BlockID != "b" || images[1].Text != "" {
				t.Fatal("unexpected card data")
			}
			for _, ev := range images {
				if !bytes.Equal(ev.ToolAttachment, data) || ev.IsError {
					t.Fatal("attachment changed")
				}
			}
		})
	}
}

func TestCodexImageReadFileReference(t *testing.T) {
	encoded, expected := testImageData(t)
	reads := 0
	call := func(ctx context.Context, method string, request any) (json.RawMessage, error) {
		reads++
		params, ok := request.(map[string]any)
		if !ok || method != "thread/images/read" || len(params) != 4 || params["threadId"] != "thread" || params["turnId"] != "turn" || params["index"] != 0 {
			t.Fatal("unexpected read", method, request)
		}
		if _, ok := ctx.Deadline(); !ok {
			t.Fatal("unbounded read")
		}
		switch params["itemId"] {
		case "img":
			return json.RawMessage(`{"result":"` + encoded + `"}`), nil
		case "foreign":
			return json.RawMessage(`{"url":"data:image/png;base64,` + encoded + `"}`), nil
		case "error":
			return nil, io.ErrClosedPipe
		default:
			t.Fatal("wrong image requested")
			return nil, nil
		}
	}
	state := &codexTurnState{images: newCodexTurnImages(t.Context(), call, "thread", "turn")}
	var events []CanonicalEvent
	parsed := &parsedTurnRequest{imageProvider: ImageResults{}, scrub: testSecretScrubber, sink: func(ev CanonicalEvent) { events = append(events, ev) }}
	const msg = `{"threadId":"thread","turnId":"turn","item":{"id":"img","type":"imageGeneration","fileId":"durable","status":"completed","result":""}}`
	for _, input := range []string{strings.Replace(msg, `"turn"`, `"prior"`, 1), strings.Replace(msg, `"thread"`, `"another"`, 1), msg, msg, strings.Replace(msg, "img", "foreign", 1), strings.Replace(msg, "img", "error", 1), strings.Replace(msg, `"img"`, `"failed","failure":{"code":"blocked"}`, 1)} {
		handleCodexItemEvent("item/completed", json.RawMessage(input), parsed, state)
	}
	if reads != 3 || len(events) != 4 || !bytes.Equal(events[0].ToolAttachment, expected) {
		t.Fatalf("%d reads, %d events", reads, len(events))
	}
	for _, ev := range events[1:] {
		if !ev.IsError || ev.ToolAttachment != nil || ev.Text != "Image unavailable" {
			t.Fatal("invalid reference exposed", ev.Text)
		}
	}
}

func mockCodexOversize() {
	reader := bufio.NewReader(os.Stdin)
	if _, err := reader.ReadString('\n'); err != nil {
		os.Exit(3)
	}
	chunk := bytes.Repeat([]byte("a"), 64<<10)
	for sent := 0; sent <= maxCodexLineBytes; sent += len(chunk) {
		if _, err := os.Stdout.Write(chunk); err != nil {
			os.Exit(3)
		}
	}
	if _, err := io.Copy(io.Discard, reader); err != nil {
		os.Exit(3)
	}
}

func TestCodexImageOversizedFrameStopsWorker(t *testing.T) {
	adapter := NewCodexAppServerAdapter(newFakeDriver("codex_excess"))
	defer func() {
		if err := adapter.Close(); err != nil {
			t.Error(err)
		}
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	_, err := adapter.RunTurn(ctx, TurnRequest{SessionID: "cap", RunID: "limit", ToolID: "codex", BinaryPath: "/bin/codex", WorkDir: t.TempDir(), Prompt: "bounded image"}, nil)
	if err == nil || ctx.Err() != nil {
		t.Fatalf("worker did not exit on a malformed frame: %v", err)
	}
}
