package projection

import (
	"encoding/json"
	"math"
	"slices"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func TestProjectionToolPayload(t *testing.T) {
	src := BlockSource{ID: "item", SessionID: "child", RunID: "turn", ToolID: "codex", CreatedAt: time.Unix(600, 0)}
	ev := adapters.CanonicalEvent{
		Title: "  Read  ", Command: "read report", Cwd: "worktree", FilePath: "report.md",
		ToolKind: "read", HasExitCode: true, ExitCode: 0, DurationMs: 17,
	}
	open := src.Tool(ev, "", "selected", true)
	if open.Title != "Read" || !open.Streaming || open.Meta.ToolStatus != "running" || open.Meta.HasExitCode || open.Meta.DurationMs != 0 {
		t.Fatalf("unexpected live tool %v", open)
	}
	done := src.Tool(ev, "Ready", "selected", false)
	if done.Streaming || done.SessionId != src.SessionID || done.Id != src.ID || done.ToolId != src.ToolID || done.CreatedAt != "1970-01-01T00:10:00Z" {
		t.Fatalf("lost block identity %v", done)
	}
	if done.Meta.TurnId != src.RunID || done.Meta.ToolStatus != "completed" || !done.Meta.HasExitCode || done.Meta.DurationMs != 17 {
		t.Fatalf("lost completion %v", done)
	}
	done.Meta.AttachmentUri = "provider-preview"
	done.Meta.EventSeq = 12
	done.Meta.CheckpointId = "checkpoint"
	done.Meta.HasGitCheckpoint = true
	raw, err := json.Marshal(StreamBlockLogPayload(done, done.ToolId))
	if err != nil {
		t.Fatal(err)
	}
	var payload BlockPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Text("content") != "Ready" || !proto.Equal(payload.Metadata(""), done.Meta) {
		t.Fatalf("tool metadata drifted on replay %v", payload.Metadata(""))
	}
}

func TestProjectionAttachmentMetadata(t *testing.T) {
	payload := BlockPayload{
		"offloaded": "true", "attachmentUri": "payload", "attachments": []any{"a", false, "b"},
		"added": int64(math.MaxInt32) + 1, "deleted": int64(math.MinInt32) - 1,
	}
	if pending := payload.Metadata(""); pending.PayloadOffloaded || pending.AttachmentUri != "payload" {
		t.Fatalf("unverified offload %v", pending)
	}
	meta := payload.Metadata("envelope")
	if !meta.PayloadOffloaded || meta.AttachmentUri != "envelope" || !slices.Equal(meta.Attachments, []string{"a", "b"}) {
		t.Fatalf("lost attachment identity %v", meta)
	}
	if meta.Added != math.MaxInt32 || meta.Deleted != math.MinInt32 {
		t.Fatalf("line counts overflowed %v", meta)
	}
}

func TestProjectionConversationBlocks(t *testing.T) {
	src := BlockSource{ID: "item", RunID: "turn", CreatedAt: time.Unix(900, 0)}
	if b := src.Text("Answer", "final_answer", "model", false); b.Content != "Answer" || b.Meta.Phase != "final_answer" || b.Meta.Model != "model" {
		t.Fatalf("wrong answer metadata %v", b)
	}
	if b := src.Thinking("Reason", "model", 15, false); !b.Collapsed || b.Streaming || b.Meta.DurationMs != 15 {
		t.Fatalf("wrong reasoning block %v", b)
	}
	if b := src.ProposedPlan("", "Plan", "model"); b.Title != "Proposed Plan" || b.Meta.Phase != "proposed_plan" || b.Content != "Plan" {
		t.Fatalf("wrong plan block %v", b)
	}
	ev := adapters.CanonicalEvent{AddedLines: 6, DeletedLines: 4, FilePath: "path"}
	if b := src.Diff(ev, "patch"); b.Meta.Added != 6 || b.Meta.Deleted != 4 || b.Meta.FilePath != "path" || b.Content != "patch" {
		t.Fatalf("wrong diff block %v", b)
	}
	if b := src.Compaction(ev); b.Meta.ToolKind != "compaction" || b.Title != "Context compacted" {
		t.Fatalf("wrong compaction notice %v", b)
	}
	if b := src.ErrorNotice("problem"); !b.Meta.IsError || StreamBlockLogPayload(b, "")["role"] != "system" {
		t.Fatalf("wrong error notice %v", b)
	}
}

func TestProjectionTurnUsage(t *testing.T) {
	turn := adapters.TurnResult{InputTokens: 37, OutputTokens: 7, CacheReadTokens: 25, CacheWriteTokens: 2, ContextWindow: 100, CostUSD: 0.5}
	ev := adapters.CanonicalEvent{InputTokens: 37, OutputTokens: 7, CacheReadTokens: 25, CacheWriteTokens: 2, ContextWindow: 100, CostUSD: 0.5}
	stream := StreamUsage("codex", ev, "model")
	result := TurnUsage("codex", turn, " model ")
	if result == nil {
		t.Fatal("nonempty turn returned no usage")
	}
	if !proto.Equal(stream, result) || result.GetTotalTokens() != 44 || result.CachedTokens != 25 || result.CacheWriteTokens != 2 || result.CostUsd != 0.5 {
		t.Fatalf("usage mismatch %v vs %v", stream, result)
	}
	if StreamUsage("codex", adapters.CanonicalEvent{}, "") != nil || TurnUsage("codex", adapters.TurnResult{}, "") != nil {
		t.Fatal("empty usage became a billable event")
	}
}

func TestProjectionAgentProgress(t *testing.T) {
	now := time.Unix(600, 0)
	plan := Plan("main", adapters.CanonicalEvent{
		PlanObjective: " Inspect checkout ", PlanSteps: []adapters.PlanStepEvent{{ID: "read", Title: "Review", Status: "running"}},
	}, now)
	if plan == nil || plan.GetObjective() != "Inspect checkout" || len(plan.Steps) != 1 || plan.Steps[0] == nil || plan.Steps[0].Status != clefpb.PlanStepStatus_PLAN_STEP_STATUS_IN_PROGRESS {
		t.Fatalf("unexpected plan %v", plan)
	}
	activity := Subagent("main", "codex", "configured", adapters.CanonicalEvent{
		Subagent: &adapters.SubagentEvent{ID: "task", Status: "running", Summary: "Review", ToolCalls: []string{"read"}},
	}, now.UnixMilli(), now)
	if activity.Prompt != "Review" || activity.Model != "configured" || activity.Role != "" {
		t.Fatalf("unexpected assignment %v", activity)
	}
	end := now.Add(time.Second)
	result := Subagent("main", "codex", "", adapters.CanonicalEvent{
		Subagent: &adapters.SubagentEvent{ID: "task", Status: "done", Summary: "Complete", ToolCalls: []string{"read", "inspect"}},
	}, now.UnixMilli(), end)
	merged := MergeSubagent(activity, result, end)
	if merged.Prompt != "Review" || merged.Output != "Complete" || merged.DurationMs != 1000 || merged.Model != "configured" || !slices.Equal(merged.ToolCalls, []string{"read", "inspect"}) {
		t.Fatalf("lost incremental activity %v", merged)
	}
	if activity.Output != "" || result.Prompt != "" {
		t.Fatal("projection mutated a source activity")
	}
}

func TestWorkerOriginsSurviveFollowUpsOnlyForTheSameProjectConversation(t *testing.T) {
	now := time.Unix(100, 0)
	first := &clefpb.SubagentActivity{Id: "thread", ChildSessionId: "thread", ParentSessionId: "main", RunId: "a", RequestRunIds: []string{"first"}}
	next := proto.CloneOf(first)
	next.RunId, next.RequestRunIds = "b", []string{"follow-up"}
	started := MergeSubagent(first, next, now)
	replay := MergeSubagent(started, next, now)
	next.RequestRunIds = nil
	completed := MergeSubagent(replay, next, now)
	if !slices.Equal(completed.RequestRunIds, []string{"first", "follow-up"}) || len(first.RequestRunIds) != 1 {
		t.Fatalf("unexpected worker origins %v", completed.RequestRunIds)
	}
	next.ParentSessionId = "other"
	if len(MergeSubagent(completed, next, now).RequestRunIds) != 0 {
		t.Fatal("worker origins leaked across conversations")
	}
}
