package adapters

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

const emptyResultBytes = 2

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
			readCtx, cancel := codexAttachmentBudget.bind(ctx)
			defer cancel()
			raw, err := call(readCtx, codexThreadImagesRead, map[string]any{"threadId": threadID, "turnId": turnID, "itemId": item, "index": 0})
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
	if p.Item.ID == "" || p.Item.Status != toolStatusCompleted || len(p.Item.Result) <= emptyResultBytes || len(p.Item.Result) > base64.StdEncoding.EncodedLen(maxGeneratedImage)+2 {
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
			handleGeneratedImage(codexItemCompleted, &item, parsed, state)
		}
	}
}

func handleGeneratedImage(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	if item.ID == "" || state.images.completed[item.ID] {
		return
	}
	ev := state.toolEvent(method, item, parsed, "image_generation", "Image generation")
	if method == codexItemStarted {
		if !state.itemState(item.ID).started.IsZero() {
			return
		}
		state.recordItemStart(item.ID, item.Phase)
		parsed.sink(ev)
		return
	}
	if method != codexItemCompleted && method != codexRawResponseItemCompleted {
		return
	}
	state.completeImage(&ev, item, parsed)
	if method == codexRawResponseItemCompleted && ev.IsError {
		return
	}
	if state.images.completed == nil {
		state.images.completed = make(map[string]bool)
	}
	state.images.completed[item.ID] = true
	parsed.sink(ev)
}

func (state *codexTurnState) completeImage(ev *CanonicalEvent, item *codexItemPayload, parsed *parsedTurnRequest) {
	if ev.ToolStatus == "completed" && item.Error == nil && item.Failure == nil {
		ev.ToolAttachment = parsed.imageProvider.GeneratedImage(state.images.data(parsed.generatedImageHome, item))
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

func inlineImage(result json.RawMessage) []byte {
	return agentio.InlineImage(result, maxGeneratedImage)
}

func savedImage(home, threadID, path string) []byte {
	return agentio.SavedImage(home, threadID, path, maxGeneratedImage)
}
