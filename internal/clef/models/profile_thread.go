package models

import (
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func Continuation(turn *adapters.TurnRequest, history sessionlog.ThreadHistory, profile, scope string, handoff bool) *adapters.ThreadReference {
	ref := continuationFor(history, scope, handoff)
	if turn.ToolID == "codex" {
		return ref
	}
	account := profileBinding(turn, profile)
	if account == "" || ref.Account != account || (ref.Fork && turn.ToolID != "claude") || history.Previous.Receiver != history.Latest.Receiver {
		return &adapters.ThreadReference{Account: account}
	}
	return ref
}

func continuationFor(h sessionlog.ThreadHistory, scope string, handoff bool) *adapters.ThreadReference {
	ref := &adapters.ThreadReference{}
	if handoff {
		return ref
	}
	if prev := h.Successful; prev.Native != nil && prev.Receiver == h.Latest.Receiver {
		ref.Account = prev.Native.Account
	}
	prior := h.Previous.Native
	fork := h.Previous.Restored || h.Previous.Epoch != h.Latest.Epoch
	if h.Previous.ID == "" && h.Origin != nil && h.Origin.Receiver == h.Latest.Receiver {
		prior = h.Origin.Native
		fork = true
	}
	if prior == nil {
		return ref
	}
	ref.Account = prior.Account
	if prior.Scope != scope {
		return ref
	}
	ref.ThreadID, ref.TurnID, ref.Fork = prior.ThreadID, prior.TurnID, fork
	return ref
}
