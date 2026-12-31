package clef

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	handoffSuffix       = " ..."
	handoffSuffixBytes  = len(handoffSuffix)
	handoffTailBudget   = 5500
	minHandoffExcerpt   = 32
	handoffEntryBudget  = 1100
	minReviewedSpace    = 64
	reviewedPrefixLimit = 1024
	minHandoffSummary   = 1350
)

const handoffBudget = 12 * 1024

func (g *Gateway) receiver(in *clefpb.SendPromptRequest) string {
	profile := ""
	if g.cfg.Policy != nil {
		profile = g.resolveSessionSandboxProfileID(in.SessionId, g.cfg.Policy.Snapshot())
	}
	return fmt.Sprintf("%x", sha256.Sum256(fmt.Appendf(nil, "%q", []string{in.ToolId, profile, magpieModel(in.ToolId)})))
}

func (g *Gateway) opPrepareHandoff(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "handoff requires the local host"); err != nil {
		return nil, err
	}
	var in clefpb.SendPromptRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	if in.WorkspaceMode == "" {
		in.WorkspaceMode = "read"
	}
	sess, err := g.prepareSessionSend(&in)
	if err != nil {
		return nil, err
	}
	if sess.SshHostId != "" || sess.ExecutionEnv == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		return nil, errors.New("handoff requires a local thread")
	}
	if g.turnInProgress(in.SessionId) {
		return nil, errors.New("wait for the active run")
	}
	return g.prepareHandoff(ctx, sess, &in)
}

func requiredHandoff() error {
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: "HANDOFF_REQUIRED", I18NKey: "err.handoff_changed", Detail: "Review the context before switching destinations."}
}

func staleHandoff() error {
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: "STALE_HANDOFF", I18NKey: "err.handoff_changed", Detail: "Thread, files or destination changed. Review the handoff again."}
}

func (g *Gateway) checkHandoffRevision(ctx context.Context, sess *clefpb.Session, in *clefpb.SendPromptRequest) error {
	if in.ExpectedRevision != "" && in.ExpectedRevision != sess.Revision {
		return staleHandoff()
	}
	if !in.HandoffConfirmed {
		return g.checkPreviousDestination(sess, in)
	}
	if sess.EventCount == 0 && (g.cfg.Sessions == nil || g.cfg.Sessions.History(sess.Id).Origin == nil) {
		return nil
	}
	preview, err := g.prepareHandoff(ctx, sess, in)
	if err != nil {
		return err
	}
	if preview.Revision != in.HandoffRevision {
		return staleHandoff()
	}
	return nil
}

func (g *Gateway) checkPreviousDestination(sess *clefpb.Session, in *clefpb.SendPromptRequest) error {
	if g.cfg.Sessions == nil {
		return nil
	}
	history := g.cfg.Sessions.History(sess.Id)
	if origin := history.Origin; origin != nil && history.Reviewed == "" && (origin.Tool != in.ToolId || origin.Receiver != g.receiver(in)) {
		return requiredHandoff()
	}
	if sess.EventCount == 0 {
		return nil
	}
	prev := history.Latest
	switching := sess.ToolId != "" && sess.ToolId != in.ToolId
	if switching || prev.Receiver != "" && prev.Receiver != g.receiver(in) {
		return requiredHandoff()
	}
	return nil
}

func handoffExcerpt(s string, n int) string {
	if len(s) <= n {
		return s
	}
	if n <= handoffSuffixBytes {
		return ""
	}
	return strings.ToValidUTF8(s[:n-handoffSuffixBytes], "") + handoffSuffix
}

func historyExcerpts(h sessionlog.ThreadHistory, tool string) string {
	parts := []string{}
	if h.First.Seq != 0 {
		b := envelopeToStreamBlock(h.First, tool)
		parts = append(parts, "Initial request\n"+handoffExcerpt(b.Content, 2048))
	}
	if h.Latest.ID != "" {
		parts = append(parts, "Latest run: "+h.Latest.Tool+" / "+h.Latest.Status)
	}
	recent := []string{}
	budget := handoffTailBudget
	for i := len(h.Tail) - 1; i >= 0 && budget > minHandoffExcerpt; i-- {
		ev := h.Tail[i]
		if ev.Seq == h.First.Seq {
			continue
		}
		b := envelopeToStreamBlock(ev, tool)
		entry, ok := projection.HistoryEntry(b)
		if !ok {
			continue
		}
		text := handoffExcerpt(b.ToolId+" "+entry, min(handoffEntryBudget, budget))
		recent = append(recent, text)
		budget -= len(text) + 1
	}
	for _, r := range slices.Backward(recent) {
		parts = append(parts, r)
	}
	return strings.Join(parts, "\n")
}

func composeHandoff(reviewed, current, extra string) string {
	const header = "Previously reviewed context\n"
	reviewed = strings.TrimPrefix(strings.TrimSuffix(reviewed, extra), header)
	if reviewed == "" {
		return handoffExcerpt(current+extra, handoffBudget)
	}
	available := handoffBudget - len(header) - len(current) - len(extra) - 1
	if available < minReviewedSpace {
		return handoffExcerpt(current+extra, handoffBudget)
	}
	if len(reviewed) > available {
		const omission = "\n[...]\n"
		prefix := min(reviewedPrefixLimit, available/4)
		tail := available - prefix - len(omission)
		reviewed = strings.ToValidUTF8(reviewed[:prefix], "") + omission + strings.ToValidUTF8(reviewed[len(reviewed)-tail:], "")
	}
	return header + reviewed + "\n" + current + extra
}

func (g *Gateway) prepareHandoff(ctx context.Context, sess *clefpb.Session, in *clefpb.SendPromptRequest) (*clefpb.PrepareHandoffResponse, error) {
	if g.cfg.Sessions == nil {
		return nil, errors.New("history unavailable")
	}
	h := g.cfg.Sessions.History(sess.Id)
	source := fallbackStr(h.Latest.Tool, sess.ToolId)
	text := historyExcerpts(h, source)
	if h.Reviewed == "" {
		text = "Thread: " + handoffExcerpt(sess.Title, 256) + "\n" + text
	}
	target := proto.CloneOf(in)
	target.HandoffConfirmed = false
	target.HandoffContext, target.HandoffRevision, target.ExpectedRevision = "", "", ""
	target.BaselineUntracked = nil
	target.BaselineMode, target.BaselineRevision = "", ""
	role := sess.AgentProfileId
	if in.AgentProfileId != nil {
		role = in.GetAgentProfileId()
	}
	g.stateMu.RLock()
	profile := proto.CloneOf(g.profiles[role])
	g.stateMu.RUnlock()
	hash := sha256.New()
	if _, err := fmt.Fprintf(hash, "%q", []string{requestDigest(target), sess.Revision, sess.WorktreePath, sess.BaseCommit, g.receiver(in), profile.String(), g.currentPermissionMode().String()}); err != nil {
		return nil, err
	}
	var extra string
	if sess.ProjectId != "" && in.WorkspaceMode != "discuss" {
		var err error
		extra, err = g.handoffProject(ctx, sess, h, hash)
		if err != nil {
			return nil, err
		}
	}
	text = composeHandoff(g.scrubber.ScrubString(h.Reviewed), g.scrubber.ScrubString(text), g.scrubber.ScrubString(extra))
	if _, err := fmt.Fprintf(hash, "%q", text); err != nil {
		return nil, err
	}
	return &clefpb.PrepareHandoffResponse{Context: text, Revision: fmt.Sprintf("%x", hash.Sum(nil)), SourceTool: source}, nil
}

func (g *Gateway) handoffProject(ctx context.Context, sess *clefpb.Session, h sessionlog.ThreadHistory, hash io.Writer) (string, error) {
	files, err := g.collectProjectDiffFiles(ctx, sess.ProjectId, sess.Id)
	if err != nil {
		return "", err
	}
	var text strings.Builder
	if len(files) > 0 {
		text.WriteString("\nChanged files (references only)")
	}
	for _, f := range files {
		if _, err := fmt.Fprintf(hash, "%q/%x", f.Path, sha256.Sum256([]byte(f.Patch))); err != nil {
			return "", err
		}
		if text.Len() < minHandoffSummary {
			text.WriteString("\n" + handoffExcerpt(f.Path, 256))
		}
	}
	if h.Reviewed == "" {
		memory, err := g.projects.ReadProjectMemory(sess.ProjectId)
		if err != nil {
			return "", err
		}
		if memory.Content != "" {
			text.WriteString("\nProject decisions\n" + handoffExcerpt(memory.Content, 900))
		}
	}
	return text.String(), ctx.Err()
}
