package projection

import (
	"cmp"
	"strconv"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/identifier"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

const (
	defaultReasoningTitle = "Reasoning"
	phaseProposedPlan     = "proposed_plan"
	compactionToolKind    = "compaction"
)

type BlockSource struct {
	ID        string
	SessionID string
	RunID     string
	ToolID    string
	CreatedAt time.Time
}

func (s BlockSource) block(kind clefpb.StreamBlockKind, role clefpb.StreamBlockRole) *clefpb.StreamBlock {
	return &clefpb.StreamBlock{
		Id:        s.ID,
		SessionId: s.SessionID,
		ToolId:    s.ToolID,
		CreatedAt: s.CreatedAt.UTC().Format(time.RFC3339),
		Kind:      kind,
		Role:      role,
		Meta:      &clefpb.StreamBlockMeta{TurnId: s.RunID},
	}
}

func (s BlockSource) Text(content, phase, model string, streaming bool) *clefpb.StreamBlock {
	blk := s.block(clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT)
	blk.Content = content
	blk.Streaming = streaming
	blk.Meta.Model = model
	blk.Meta.Phase = phase
	return blk
}

func (s BlockSource) Thinking(content, model string, duration int64, streaming bool) *clefpb.StreamBlock {
	blk := s.block(clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING, clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT)
	blk.Title = defaultReasoningTitle
	blk.Content = content
	blk.Streaming = streaming
	blk.Collapsed = !streaming
	blk.Meta.Model = model
	blk.Meta.DurationMs = duration
	return blk
}

func (s BlockSource) ProposedPlan(title, content, model string) *clefpb.StreamBlock {
	blk := s.Text(content, phaseProposedPlan, model, false)
	blk.Title = cmp.Or(strings.TrimSpace(title), "Proposed Plan")
	return blk
}

func (s BlockSource) Diff(ev adapters.CanonicalEvent, content string) *clefpb.StreamBlock {
	blk := s.block(clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF, clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT)
	blk.Title = cmp.Or(strings.TrimSpace(ev.Title), "Workspace Diff")
	blk.Content = content
	blk.Meta.FilePath = ev.FilePath
	blk.Meta.Added = ev.AddedLines
	blk.Meta.Deleted = ev.DeletedLines
	blk.Meta.ToolKind = ev.ToolKind
	blk.Meta.ToolStatus = cmp.Or(strings.TrimSpace(ev.ToolStatus), "completed")
	blk.Meta.DurationMs = ev.DurationMs
	blk.Meta.IsError = ev.IsError
	return blk
}

func (s BlockSource) Tool(ev adapters.CanonicalEvent, content, model string, streaming bool) *clefpb.StreamBlock {
	blk := s.block(clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL, clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT)
	blk.Title = cmp.Or(strings.TrimSpace(ev.Title), "tool")
	blk.Content = content
	blk.Streaming = streaming
	blk.Meta.Command = ev.Command
	blk.Meta.Cwd = ev.Cwd
	blk.Meta.FilePath = ev.FilePath
	blk.Meta.ToolKind = ev.ToolKind
	blk.Meta.Model = model
	blk.Meta.IsError = ev.IsError
	if streaming {
		blk.Meta.ToolStatus = cmp.Or(strings.TrimSpace(ev.ToolStatus), "running")
		return blk
	}
	blk.Meta.ToolStatus = cmp.Or(strings.TrimSpace(ev.ToolStatus), "completed")
	blk.Meta.ExitCode = ev.ExitCode
	blk.Meta.HasExitCode = ev.HasExitCode
	blk.Meta.DurationMs = ev.DurationMs
	return blk
}

func (s BlockSource) Compaction(ev adapters.CanonicalEvent) *clefpb.StreamBlock {
	blk := s.block(clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE, clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM)
	blk.Title = cmp.Or(strings.TrimSpace(ev.Title), "Context compacted")
	blk.Content = cmp.Or(strings.TrimSpace(ev.Text), "Earlier conversation context was compacted.")
	blk.Meta.ToolKind = compactionToolKind
	return blk
}

func (s BlockSource) ErrorNotice(message string) *clefpb.StreamBlock {
	blk := s.block(clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE, clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM)
	blk.Title = "Error"
	blk.Content = message
	blk.Meta.IsError = true
	return blk
}

const maxBlockSuffixBytes = 32

func BlockSuffix(raw string, seq int) string {
	cleaned := identifier.Segment(strings.TrimSpace(raw), '_')
	if cleaned == "" {
		return strconv.Itoa(seq)
	}
	if len(cleaned) > maxBlockSuffixBytes {
		return cleaned[:maxBlockSuffixBytes]
	}
	return cleaned
}
