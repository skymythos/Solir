package clef

import (
	"context"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

const (
	maxFeedbackEntries = 500
	maxFeedbackBlockID = 512
	maxFeedbackRunes   = 1000
)

const (
	noteRead    = "read"
	noteSummary = "summary"
	noteMemory  = "memory"
	noteRate    = "rate"
)

func (g *Gateway) opSessionNotes(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, nativeHostRequired("chat memories and feedback require the local host")
	}
	var in clefpb.SessionNotesRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	if !isSingleSafeSegment(in.SessionId) || g.cfg.Sessions == nil {
		return nil, historyChanged()
	}
	sid := in.SessionId
	unlock := g.lockQueue(sid)
	defer unlock()
	sess, err := g.activeSession(sid)
	if err != nil {
		return nil, err
	}
	if !g.localThread(sess) || sess.Epoch != in.ExpectedEpoch {
		return nil, historyChanged()
	}
	notes, err := g.cfg.Sessions.Notes(sid)
	if err != nil {
		return nil, err
	}
	if in.Action == noteRead {
		return g.notesResult(sess, notes), nil
	}
	if in.ExpectedVersion != notes.Version {
		return nil, historyChanged()
	}
	if in.Action == noteSummary {
		return g.memorySummary(ctx, sess, notes)
	}
	return g.changeNotes(ctx, sess, notes, &in)
}

func (g *Gateway) memoryReceiver(s *clefpb.Session) string {
	return g.receiver(&clefpb.SendPromptRequest{SessionId: s.Id, ToolId: s.ToolId})
}

func (g *Gateway) notesResult(s *clefpb.Session, notes sessionlog.Notes) *clefpb.SessionNotes {
	r := &clefpb.SessionNotes{SessionId: s.Id, Version: notes.Version, ToolId: s.ToolId, Started: s.EventCount > 0 || s.LastSeq > 0}
	if notes.Receiver != "" && notes.Receiver == g.memoryReceiver(s) {
		r.Configured = true
		r.InheritUse = notes.InheritUse
		if notes.Use && g.adapters != nil {
			r.SummaryAvailable = g.adapters.HasThreadMemory(s.Id, g.nativeMemoryThread(s))
		}
		r.UseMemories = notes.Use
		r.GenerateMemories = notes.Generate
	}
	for _, item := range notes.Feedback {
		r.Feedback = append(r.Feedback, &clefpb.ResponseFeedback{BlockId: item.BlockID, Rating: item.Rating, Detail: item.Detail})
	}
	return r
}

func (g *Gateway) nativeMemoryThread(s *clefpb.Session) adapters.ThreadReference {
	latest := g.cfg.Sessions.History(s.Id).Latest
	if latest.Native == nil || latest.Receiver != g.memoryReceiver(s) {
		return adapters.ThreadReference{}
	}
	return adapters.ThreadReference{ThreadID: latest.Native.ThreadID, Account: latest.Native.Account}
}

func (g *Gateway) memorySummary(ctx context.Context, s *clefpb.Session, n sessionlog.Notes) (proto.Message, error) {
	result := g.notesResult(s, n)
	if g.adapters.Capabilities(s.ToolId).Memory != adapters.Native || !result.UseMemories || g.adapters == nil {
		return nil, historyChanged()
	}
	summary, err := g.adapters.ReadThreadMemory(ctx, s.Id, g.nativeMemoryThread(s))
	if err != nil {
		return nil, err
	}
	result.Summary = g.scrubber.ScrubString(summary)
	return result, nil
}

func (g *Gateway) changeNotes(ctx context.Context, s *clefpb.Session, n sessionlog.Notes, in *clefpb.SessionNotesRequest) (*clefpb.SessionNotes, error) {
	if _, busy := g.admissions.LoadOrStore(s.Id, struct{}{}); busy {
		return nil, historyChanged()
	}
	defer g.admissions.Delete(s.Id)
	var applied bool
	var err error
	switch in.Action {
	case noteMemory:
		applied, err = g.setMemory(ctx, s, &n, in)
	case noteRate:
		err = g.rateAnswer(s, &n, in)
	default:
		return nil, errors.New("unsupported session note action")
	}
	if err != nil {
		return nil, err
	}
	saved, err := g.cfg.Sessions.SaveNotes(s.Id, n)
	if err != nil {
		if applied {
			g.dropRuntimeSession(s.Id)
		}
		return nil, err
	}
	result := g.notesResult(s, saved)
	result.Deferred = in.Action == noteMemory && !applied
	return result, nil
}

func (g *Gateway) setMemory(ctx context.Context, s *clefpb.Session, n *sessionlog.Notes, in *clefpb.SessionNotesRequest) (bool, error) {
	if g.adapters.Capabilities(s.ToolId).Memory != adapters.Native || g.turnInProgress(s.Id) {
		return false, historyChanged()
	}
	prev := g.notesResult(s, *n)
	if prev.Started && prev.UseMemories != in.UseMemories {
		return false, historyChanged()
	}
	n.InheritUse = prev.Started && (!prev.Configured || n.InheritUse)
	n.Use, n.Generate, n.Receiver = in.UseMemories, in.GenerateMemories, g.memoryReceiver(s)
	if !prev.Started || g.adapters == nil {
		return false, nil
	}
	applied, err := g.adapters.SetMemoryMode(ctx, s.Id, g.nativeMemoryThread(s), in.GenerateMemories)
	if !applied || err != nil {
		g.dropRuntimeSession(s.Id)
	}
	return applied, err
}

func (g *Gateway) rateAnswer(s *clefpb.Session, n *sessionlog.Notes, in *clefpb.SessionNotesRequest) error {
	if err := checkAnswerRating(s, in); err != nil {
		return err
	}
	events, _, err := g.cfg.Sessions.Page(s.Id, in.EventSeq+1, s.Epoch, 1)
	if err != nil || len(events) != 1 || events[0].Seq != in.EventSeq {
		return historyChanged()
	}
	answer := envelopeToStreamBlock(events[0], s.ToolId)
	if answer.Id != in.BlockId || answer.Role != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT || events[0].BlockKind != sessionlog.BlockText {
		return historyChanged()
	}
	n.Feedback = slices.DeleteFunc(n.Feedback, func(item sessionlog.ResponseFeedback) bool { return item.BlockID == in.BlockId })
	if in.Rating == "" {
		return nil
	}
	if len(n.Feedback) >= maxFeedbackEntries {
		return errors.New("feedback limit reached")
	}
	n.Feedback = append(n.Feedback, sessionlog.ResponseFeedback{BlockID: in.BlockId, Rating: in.Rating, Detail: g.scrubber.ScrubString(strings.TrimSpace(in.Detail))})
	return nil
}

func checkAnswerRating(s *clefpb.Session, in *clefpb.SessionNotesRequest) error {
	if in.EventSeq < 1 || in.EventSeq > s.LastSeq || in.BlockId == "" || len(in.BlockId) > maxFeedbackBlockID {
		return historyChanged()
	}
	if in.Rating != "" && in.Rating != "up" && in.Rating != "down" {
		return errors.New("invalid rating")
	}
	if utf8.RuneCountInString(in.Detail) > maxFeedbackRunes {
		return errors.New("feedback exceeds length limit")
	}
	return nil
}

func (g *Gateway) turnMemory(req *clefpb.SendPromptRequest) (*adapters.MemoryPreferences, error) {
	if g.adapters.Capabilities(req.ToolId).Memory != adapters.Native || g.cfg.Sessions == nil || req.HandoffConfirmed {
		return nil, nil
	}
	n, err := g.cfg.Sessions.Notes(req.SessionId)
	if err != nil {
		return nil, err
	}
	if n.Receiver == "" || n.Receiver != g.receiver(req) {
		return nil, nil
	}
	return &adapters.MemoryPreferences{Use: n.Use, Generate: n.Generate, InheritUse: n.InheritUse}, nil
}
