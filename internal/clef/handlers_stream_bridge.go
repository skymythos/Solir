package clef

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/clef/rejoin"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	maxInlineStreamBytes    = rejoin.MaxInlineStreamBytes
	inlineTruncationNotice  = "\n... [output truncated for inline display]"
	defaultFinalAnswerPhase = "final_answer"
)

type activeTextStream struct {
	pending string
	blockID string
	itemKey string
	phase   string
	model   string
	buf     strings.Builder
}

type activeThinkingStream struct {
	blockID   string
	itemKey   string
	model     string
	startedAt time.Time
	buf       strings.Builder
}

type activeToolStream struct {
	blockID   string
	itemKey   string
	title     string
	toolKind  string
	command   string
	cwd       string
	filePath  string
	startedAt time.Time
	buf       strings.Builder
	truncated bool
	completed bool
}

type structuredStreamBridge struct {
	workDir           string
	readOnlySourceDir string
	readOnly          bool
	eventMu           sync.Mutex
	finished          bool
	gw                *Gateway
	ctx               context.Context
	conn              *peerConn
	sessionID         string
	projectID         string
	runID             string
	toolID            string
	fallbackModel     string
	mainBlockID       string

	mu               sync.Mutex
	seq              int
	streamedText     bool
	emittedError     bool
	lastErrorMsg     string
	emittedFileDiff  bool
	activeText       *activeTextStream
	activeThink      *activeThinkingStream
	tools            map[string]*activeToolStream
	startedSubagents map[string]bool
	stoppedSubagents map[string]bool
	subagentStarts   map[string]int64
	approvalWG       sync.WaitGroup
}

func newStructuredStreamBridge(
	gw *Gateway,
	ctx context.Context,
	conn *peerConn,
	sessionID, projectID, runID, toolID, fallbackModel, mainBlockID string,
) *structuredStreamBridge {
	return &structuredStreamBridge{
		gw:               gw,
		ctx:              ctx,
		conn:             conn,
		sessionID:        sessionID,
		projectID:        projectID,
		runID:            runID,
		toolID:           toolID,
		fallbackModel:    fallbackModel,
		mainBlockID:      mainBlockID,
		tools:            make(map[string]*activeToolStream),
		startedSubagents: make(map[string]bool),
		stoppedSubagents: make(map[string]bool),
		subagentStarts:   make(map[string]int64),
	}
}

func (b *structuredStreamBridge) didStreamText() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.streamedText
}

func (b *structuredStreamBridge) didEmitError() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.emittedError
}

func (b *structuredStreamBridge) nextSeqLocked() int {
	b.seq++
	return b.seq
}

func (b *structuredStreamBridge) publishCapabilities() {
	sess := b.gw.sessionSnapshot(b.sessionID)
	if sess != nil && sess.LatestRun.GetRunId() == b.runID && sess.ToolId == b.toolID {
		b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, b.sessionID, sess)
	}
}

func (b *structuredStreamBridge) handleEvent(ev adapters.CanonicalEvent) {
	b.eventMu.Lock()
	defer b.eventMu.Unlock()
	if b.finished || b.ctx.Err() != nil {
		return
	}
	switch ev.Kind {
	case adapters.EventCapabilitiesChanged:
		b.publishCapabilities()
	case adapters.EventTextDelta:
		b.emitTextDelta(ev)
	case adapters.EventThinkingDelta:
		b.emitThinkingDelta(ev)
	case adapters.EventToolCall:
		b.emitToolStarted(ev)
	case adapters.EventToolDelta:
		b.emitToolDelta(ev)
	case adapters.EventToolCompleted:
		b.emitToolCompleted(ev)
	case adapters.EventDiff:
		b.emitDiff(ev)
	default:
		b.handleControlEvent(ev)
	}
}

func (b *structuredStreamBridge) handleControlEvent(ev adapters.CanonicalEvent) {
	switch ev.Kind {
	case adapters.EventPlanUpdated:
		b.emitPlan(ev)
	case adapters.EventPlanProposed:
		b.emitProposedPlan(ev)
	case adapters.EventSubagentUpdated:
		b.emitSubagent(ev)
	case adapters.EventImageFallback:
		b.gw.publishImageFallback(b.sessionID, b.runID, b.toolID)
	case adapters.EventCompaction:
		b.emitCompaction(ev)
	case adapters.EventUsageUpdated:
		b.emitUsage(ev)
	case adapters.EventError:
		b.emitErrorNotice(ev)
	case adapters.EventApprovalNeeded:
		if ev.Approval != nil {
			b.spawnApprovalHandler(*ev.Approval)
		}
	case adapters.EventUserInputNeeded:
		if ev.UserInput != nil {
			b.spawnUserInputHandler(*ev.UserInput)
		}
	}
}

func (b *structuredStreamBridge) publishDelta(blockID, delta string) {
	if blockID == "" || delta == "" {
		return
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, b.sessionID, &clefpb.ItemDelta{
		SessionId: b.sessionID,
		BlockId:   blockID,
		Delta:     delta,
	})
}

func (b *structuredStreamBridge) blockSource(id string) projection.BlockSource {
	return projection.BlockSource{
		ID:        id,
		SessionID: b.sessionID,
		RunID:     b.runID,
		ToolID:    b.toolID,
		CreatedAt: time.Now(),
	}
}

func (b *structuredStreamBridge) emitCompaction(ev adapters.CanonicalEvent) {
	b.mu.Lock()
	seq := b.nextSeqLocked()
	b.mu.Unlock()
	id := fmt.Sprintf("blk-compact-%s-%s", b.runID, projection.BlockSuffix(ev.BlockID, seq))
	blk := b.blockSource(id).Compaction(ev)
	b.gw.publishCompletedItem(blk, sessionlog.BlockNotice, b.toolID, true)
	b.gw.dispatchHook(context.WithoutCancel(b.ctx), b.projectID, b.sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT, b.toolID, map[string]any{
		"blockId": blk.GetId(),
		"title":   blk.GetTitle(),
		"toolId":  b.toolID,
		"source":  "stream",
	})
}

func (b *structuredStreamBridge) emitUsage(ev adapters.CanonicalEvent) {
	usage := projection.StreamUsage(b.toolID, ev, b.fallbackModel)
	if usage == nil {
		return
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_USAGE_UPDATED, b.sessionID, usage)
}

func (b *structuredStreamBridge) emitErrorNotice(ev adapters.CanonicalEvent) {
	msg := strings.TrimSpace(ev.ErrMsg)
	if msg == "" {
		return
	}
	b.mu.Lock()
	if b.lastErrorMsg == msg {
		b.mu.Unlock()
		return
	}
	b.lastErrorMsg = msg
	b.emittedError = true
	seq := b.nextSeqLocked()
	b.mu.Unlock()
	id := fmt.Sprintf("blk-err-%s-%d", b.runID, seq)
	blk := b.blockSource(id).ErrorNotice(clampInlineStreamText(msg))
	b.gw.publishCompletedItem(blk, sessionlog.BlockNotice, b.toolID, true)
}

func (b *structuredStreamBridge) finish() {
	b.eventMu.Lock()
	b.finished = true
	b.eventMu.Unlock()
	b.approvalWG.Wait()
	b.finalizeActiveThinking()
	b.finalizeActiveText(true)
	b.finalizeOpenTools()
}

func (g *Gateway) publishCompletedItem(blk *clefpb.StreamBlock, kind sessionlog.StreamBlockKind, tool string, persist bool) {
	if persist && g.cfg.Sessions != nil {
		event, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: blk.SessionId, CLI: tool, Type: "item.completed", BlockID: blk.Id, BlockKind: kind, Payload: projection.StreamBlockLogPayload(blk, tool)})
		if err != nil {
			slog.Warn("persist completed block", "sessionId", blk.SessionId, "block", blk.Id, "err", err)
		}
		if blk.Meta == nil {
			blk.Meta = &clefpb.StreamBlockMeta{}
		}
		blk.Meta.EventSeq = event.Seq
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, blk.SessionId, blk)
}
