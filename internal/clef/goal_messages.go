package clef

import (
	"context"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

const maxGoalSignalSize = len("[goal-complete]")

const (
	phaseGoalStart        = "goal_start"
	phaseGoalContinuation = "goal_continuation"
)

type goalTurnKey struct{}
type goalTurn struct {
	instruction string
	phase       string
}

func newGoalTurn(goal *clefpb.SessionGoal) goalTurn {
	phase := phaseGoalStart
	if goal.TimeUsedMs > 0 || goal.TokensUsed > 0 || goal.RunId != "" {
		phase = phaseGoalContinuation
	}
	return goalTurn{instruction: goalInstruction(goal), phase: phase}
}

func turnGoal(ctx context.Context) goalTurn {
	turn, _ := ctx.Value(goalTurnKey{}).(goalTurn)
	return turn
}

func (goal goalTurn) modelRequest(in *clefpb.SendPromptRequest) *clefpb.SendPromptRequest {
	if goal.instruction == "" {
		return in
	}
	req := proto.CloneOf(in)
	req.Prompt = goal.instruction
	return req
}

func (goal goalTurn) visibleText(text string) string {
	if goal.instruction == "" {
		return text
	}
	clean := strings.TrimSpace(text)
	start := strings.LastIndexByte(clean, '\n') + 1
	switch strings.TrimSpace(clean[start:]) {
	case "[goal-complete]", "[goal-continue]", "[goal-blocked]":
		return strings.TrimSpace(clean[:start])
	}
	return text
}

func (goal goalTurn) visibleDelta(text *activeTextStream, delta string) string {
	if goal.instruction == "" {
		return delta
	}
	chunk := text.pending + delta
	text.pending = ""
	last := strings.LastIndexByte(chunk, '\n') + 1
	fragment := strings.TrimSpace(chunk[last:])
	if fragment == "" || len(fragment) > maxGoalSignalSize {
		return chunk
	}
	for _, signal := range []string{"[goal-complete]", "[goal-continue]", "[goal-blocked]"} {
		if strings.HasPrefix(signal, fragment) {
			text.pending = chunk[last:]
			return chunk[:last]
		}
	}
	return chunk
}
