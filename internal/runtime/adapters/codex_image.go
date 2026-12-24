package adapters

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const maxGeneratedImage = 5 << 20

type codexTurnImages struct {
	threadID  string
	turnID    string
	read      func(string) json.RawMessage
	completed map[string]bool
}

type codexImageCall func(context.Context, string, any) (json.RawMessage, error)

func newCodexTurnImages(ctx context.Context, call codexImageCall, threadID, turnID string) codexTurnImages {
	return codexTurnImages{
		threadID: threadID, turnID: turnID,
		read: func(item string) json.RawMessage {
			readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			raw, err := call(readCtx, "thread/images/read", map[string]any{"threadId": threadID, "turnId": turnID, "itemId": item, "index": 0})
			var reply struct {
				Result json.RawMessage `json:"result"`
			}
			if err != nil || json.Unmarshal(raw, &reply) != nil {
				return nil
			}
			return reply.Result
		},
	}
}

func (images codexTurnImages) matches(threadID, turnID string) bool {
	return threadID != "" && turnID != "" && images.threadID == threadID && images.turnID == turnID
}

func codexRawImage(raw json.RawMessage) *codexItemParams {
	if !bytes.Contains(raw, []byte(`"image_generation_call"`)) {
		return nil
	}
	var p struct {
		ThreadID string `json:"threadId"`
		TurnID   string `json:"turnId"`
		Item     struct {
			Type   string          `json:"type"`
			ID     string          `json:"id"`
			Status string          `json:"status"`
			Result json.RawMessage `json:"result"`
			Prompt string          `json:"revised_prompt"`
		} `json:"item"`
	}
	if json.Unmarshal(raw, &p) != nil || p.ThreadID == "" || p.TurnID == "" || p.Item.Type != "image_generation_call" {
		return nil
	}
	if p.Item.ID == "" || p.Item.Status != "completed" || len(p.Item.Result) <= 2 || len(p.Item.Result) > base64.StdEncoding.EncodedLen(maxGeneratedImage)+2 {
		return nil
	}
	item := &codexItemPayload{Type: "imageGeneration", ID: p.Item.ID, Status: p.Item.Status, Result: p.Item.Result, RevisedPrompt: p.Item.Prompt}
	return &codexItemParams{ThreadID: p.ThreadID, TurnID: p.TurnID, Item: item}
}

func handleCompletedImages(data json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var completed struct {
		Turn struct {
			Items []json.RawMessage `json:"items"`
		} `json:"turn"`
	}
	if json.Unmarshal(data, &completed) != nil {
		return
	}
	for _, raw := range completed.Turn.Items {
		if !bytes.Contains(raw, []byte(`"imageGeneration"`)) {
			continue
		}
		var item codexItemPayload
		if json.Unmarshal(raw, &item) == nil && item.Type == "imageGeneration" {
			handleGeneratedImage("item/completed", &item, parsed, state)
		}
	}
}

func handleGeneratedImage(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	if item.ID == "" || state.images.completed[item.ID] {
		return
	}
	ev := parsed.baseEvent(EventToolCall)
	ev.Title = "Image generation"
	ev.BlockID = item.ID
	ev.ToolKind = "image_generation"
	ev.ToolStatus = "running"
	if method == "item/started" {
		if _, started := state.itemStartedAt[item.ID]; started {
			return
		}
		state.recordItemStart(item.ID, item.Phase)
		parsed.sink(ev)
		return
	}
	if method != "item/completed" && method != "rawResponseItem/completed" {
		return
	}
	state.completeImage(&ev, item, parsed)
	if method == "rawResponseItem/completed" && ev.IsError {
		return
	}
	if state.images.completed == nil {
		state.images.completed = make(map[string]bool)
	}
	state.images.completed[item.ID] = true
	parsed.sink(ev)
}

func (state *codexTurnState) completeImage(ev *CanonicalEvent, item *codexItemPayload, parsed *parsedTurnRequest) {
	ev.Kind = EventToolCompleted
	ev.DurationMs = state.resolveDurationMs(item.ID, item.DurationMs)
	ev.ToolStatus, ev.IsError = normalizeCodexToolStatus(item.Status, nil)
	if ev.ToolStatus == "completed" && item.Error == nil && item.Failure == nil {
		ev.ToolAttachment = state.images.generatedImage(parsed.generatedImageHome, item)
		ev.Text = parsed.scrub(item.RevisedPrompt)
	}
	if len(ev.ToolAttachment) == 0 {
		ev.IsError = true
		if ev.ToolStatus != "declined" {
			ev.ToolStatus = "failed"
		}
		ev.Text = "Image unavailable"
	}
}

func (images codexTurnImages) data(home string, item *codexItemPayload) []byte {
	if item.FileID != "" {
		if images.read == nil {
			return nil
		}
		return inlineImage(images.read(item.ID))
	}
	if data := savedImage(home, images.threadID, item.SavedPath); len(data) > 0 {
		return data
	}
	return inlineImage(item.Result)
}

func (images codexTurnImages) generatedImage(home string, item *codexItemPayload) []byte {
	data := images.data(home, item)
	if len(data) == 0 || len(data) > maxGeneratedImage {
		return nil
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 16384 || cfg.Height > 16384 || cfg.Width*cfg.Height > 24_000_000 {
		return nil
	}
	return data
}

func inlineImage(result json.RawMessage) []byte {
	if len(result) > base64.StdEncoding.EncodedLen(maxGeneratedImage)+2 {
		return nil
	}
	var encoded string
	if json.Unmarshal(result, &encoded) != nil {
		return nil
	}
	data, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil {
		return nil
	}
	return data
}

func savedImage(home, threadID, path string) []byte {
	if !filepath.IsAbs(home) || !filepath.IsAbs(path) || threadID == "" || strings.ContainsAny(threadID, "./\\") {
		return nil
	}
	dir := filepath.Join(home, "generated_images", threadID)
	if filepath.Dir(path) != dir || filepath.Clean(path) != path {
		return nil
	}
	root, err := os.OpenRoot(home)
	if err != nil {
		return nil
	}
	defer func() { _ = root.Close() }()
	images := imageDirectory(root, "generated_images")
	if images == nil {
		return nil
	}
	defer func() { _ = images.Close() }()
	thread := imageDirectory(images, threadID)
	if thread == nil {
		return nil
	}
	defer func() { _ = thread.Close() }()
	return readImageFile(thread, filepath.Base(path))
}

func imageDirectory(parent *os.Root, name string) *os.Root {
	info, err := parent.Lstat(name)
	if err != nil || !info.IsDir() {
		return nil
	}
	dir, err := parent.OpenRoot(name)
	if err != nil {
		return nil
	}
	opened, err := dir.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		defer func() { _ = dir.Close() }()
		return nil
	}
	return dir
}

func readImageFile(root *os.Root, name string) []byte {
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxGeneratedImage {
		return nil
	}
	f, err := root.Open(name)
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(f, maxGeneratedImage+1))
	if err != nil {
		return nil
	}
	return data
}
