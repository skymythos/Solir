package orchestration

import (
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"slices"
)

type historyDecoder func(sessionlog.EventEnvelope, string) *clefpb.StreamBlock

func LatestAssistantOutput(history sessionlog.ThreadHistory, toolID string, decode historyDecoder) string {
	run := history.Latest
	if run.Status != sessionlog.RunDone || run.Tool != toolID || run.AcceptedSeq == 0 || history.Reviewed != "" {
		return ""
	}
	for _, event := range slices.Backward(history.Tail) {
		if event.Seq <= run.AcceptedSeq {
			break
		}
		block := decode(event, run.Tool)
		if block.Role == clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT && block.ToolId == run.Tool {
			return block.Content
		}
	}
	return ""
}
