package clef

import (
	"context"
	"errors"
	"slices"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/navigation"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const navigationReadLimit = 12 << 20

const (
	maxNavigationRequestID = 160
	maxNavigationJobs      = 24
	minNavigationCharge    = 4096
)

const (
	navigationActionCancel  = "cancel"
	navigationWorkspace     = "workspace"
	navigationUnsupported   = "unsupported"
	navigationCancelled     = "cancelled"
	navigationPaused        = "paused"
	navigationMissing       = "missing"
	navigationUnavailable   = "unavailable"
	navigationActionStatus  = "status"
	navigationReady         = "ready"
	navigationActionPrepare = "prepare"
)

type navRequest = clefpb.CodeNavigationRequest
type navResponse = clefpb.CodeNavigationResponse

func (g *Gateway) opCodeNavigation(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, protectedReview()
	}
	var in navRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.GetRequestId() == "" || len(in.GetRequestId()) > maxNavigationRequestID {
		return nil, navigation.ErrUnsupported
	}
	job := navigationJob{peer: conn, id: in.GetRequestId()}
	if in.GetAction() == navigationActionCancel {
		return g.navigation.cancel(job), nil
	}
	out := &navResponse{Language: navigation.Language(in.GetPath())}
	sess, err := g.localToolCopy(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		out.Status = navigationWorkspace
		return out, nil
	}
	if out.Language == "" {
		out.Status = navigationUnsupported
		return out, nil
	}
	lifetime, cancel := navigationBudget(out.Language).bind(ctx)
	defer cancel()
	server, err := g.beginNavigation(job, sess.GetWorktreePath(), &in, out, cancel)
	if err != nil || out.Status != "" {
		return out, err
	}
	defer g.navigation.end(job)
	err = g.runNavigation(lifetime, sess, server, &in, out)
	out.Status = navigationStatus(err)
	return out, nil
}

func (n *navigationHost) cancel(job navigationJob) *navResponse {
	n.mu.Lock()
	defer n.mu.Unlock()
	if f, ok := n.jobs[job]; ok {
		f.cancel()
		return &navResponse{Status: navigationCancelled}
	}
	peer := job.peer
	if len(peer.cancelledQueries) == 64 {
		peer.cancelledQueries = slices.Delete(peer.cancelledQueries, 0, 1)
	}
	peer.cancelledQueries = append(peer.cancelledQueries, job.id)
	return &navResponse{Status: navigationCancelled}
}

func (n *navigationHost) end(job navigationJob) {
	n.mu.Lock()
	defer n.mu.Unlock()
	delete(n.jobs, job)
}

func (g *Gateway) navigationServerStatus(project, root string, server navigation.Server, out *navResponse) {
	out.Server = g.languageServer(server)
	if out.Server != nil {
		snapshot, active := g.navigation.pool.Status(project, root, server.Key)
		out.Server.Active = active
		out.Progress = snapshot.Progress
		out.Capabilities = snapshot.Capabilities
	}
}

func (g *Gateway) beginNavigation(job navigationJob, root string, in *navRequest, out *navResponse, cancel context.CancelFunc) (navigation.Server, error) {
	n := g.navigation
	n.mu.Lock()
	defer n.mu.Unlock()
	if i := slices.Index(job.peer.cancelledQueries, job.id); i >= 0 {
		job.peer.cancelledQueries = slices.Delete(job.peer.cancelledQueries, i, i+1)
		out.Status = navigationCancelled
		return navigation.Server{}, nil
	}
	opts, err := g.readNavigationOptions()
	if err != nil {
		return navigation.Server{}, err
	}
	server := opts.server(out.Language)
	g.navigationServerStatus(in.GetProjectId(), root, server, out)
	switch {
	case opts.paused(in.GetProjectId(), out.Language):
		out.Status = navigationPaused
	case server.Name == "":
		out.Status = navigationMissing
	case !out.Server.GetAvailable() || !g.serverLocation(server.Path):
		out.Status = navigationUnavailable
	case out.Server.GetMissingRuntime() != "":
		out.Status = g.runtimeStatus(server)
	case in.GetAction() == navigationActionStatus:
		out.Status = navigationReady
	case !navigation.IsAction(in.GetAction()):
		out.Status = navigationUnsupported
	default:
		if _, exists := n.jobs[job]; exists || len(n.jobs) >= maxNavigationJobs {
			return server, navigation.ErrBusy
		}
		n.jobs[job] = navigationFlight{project: in.GetProjectId(), language: out.Language, cancel: cancel}
	}
	return server, nil
}

func (g *Gateway) runtimeStatus(server navigation.Server) string {
	if !server.Matches(g.cfg.UserHome) {
		return "unavailable"
	}
	return "runtime"
}

func navigationStatus(err error) string {
	switch {
	case err == nil:
		return "ready"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	case errors.Is(err, context.Canceled):
		return "cancelled"
	case errors.Is(err, navigation.ErrStopped):
		return "stopped"
	case errors.Is(err, navigation.ErrUnsupported):
		return "unsupported"
	case errors.Is(err, navigation.ErrUnavailable), errors.Is(err, sandbox.ErrOfflineUnavailable):
		return "unavailable"
	case errors.Is(err, errToolDocument):
		return "stale"
	case errors.Is(err, navigation.ErrBusy):
		return "busy"
	default:
		return "failed"
	}
}

func (g *Gateway) navigationDocument(ctx context.Context, sess *clefpb.Session, in *navRequest) (*clefpb.ReadFileResponse, error) {
	if in.GetRevision() == "" {
		return nil, errToolDocument
	}
	doc, err := g.toolDocument(ctx, sess, in.GetPath(), in.GetRevision())
	if err != nil {
		return nil, errToolDocument
	}
	if in.Draft != nil {
		if len(in.GetDraft()) > int(maxTextFileReadBytes) || g.scrubber.ScrubString(in.GetDraft()) != in.GetDraft() {
			return nil, errToolDocument
		}
		doc.Content = in.GetDraft()
	}
	if in.GetAction() == navigationActionPrepare {
		return doc, nil
	}
	lines := strings.Split(doc.GetContent(), "\n")
	if int(in.GetLine()) >= len(lines) {
		return nil, errToolDocument
	}
	if _, ok := navigation.Offset(strings.TrimSuffix(lines[in.GetLine()], "\r"), in.GetCharacter()); !ok {
		return nil, errToolDocument
	}
	return doc, nil
}

func (g *Gateway) runNavigation(ctx context.Context, sess *clefpb.Session, server navigation.Server, in *navRequest, out *navResponse) error {
	doc, err := g.navigationDocument(ctx, sess, in)
	if err != nil {
		return err
	}
	query := navigation.Request{
		Project: in.GetProjectId(), Root: sess.GetWorktreePath(), Path: in.GetPath(), Content: doc.GetContent(), Action: in.GetAction(),
		Position: navigation.Position{Line: in.GetLine(), Character: in.GetCharacter()},
	}
	res, err := g.navigation.pool.Run(ctx, server, query)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	current, err := g.localToolCopy(sess.GetProjectId(), sess.GetId())
	if err != nil || current.GetWorktreePath() != sess.GetWorktreePath() {
		return errToolDocument
	}
	if _, err := g.toolDocument(ctx, current, in.GetPath(), in.GetRevision()); err != nil {
		return errToolDocument
	}
	out.Capabilities = res.Capabilities
	out.Progress = res.Progress
	out.Incomplete = res.Incomplete
	if res.DocumentOnly {
		out.Detail = "document"
	}
	g.previewLocations(ctx, sess, doc, res.Locations, out)
	g.navigation.mu.Lock()
	defer g.navigation.mu.Unlock()
	if err := ctx.Err(); err != nil {
		out.Locations = nil
		return err
	}
	g.navigation.versions[server.Key] = g.scrubber.ScrubString(res.Version)
	g.navigationServerStatus(in.GetProjectId(), sess.GetWorktreePath(), server, out)
	return nil
}

type navigationPreview struct {
	revision string
	lines    []string
}

func (g *Gateway) previewLocations(ctx context.Context, sess *clefpb.Session, doc *clefpb.ReadFileResponse, locations []navigation.Location, out *navResponse) {
	if len(locations) == 0 {
		return
	}
	known := map[string]navigationPreview{doc.GetRelPath(): {revision: doc.GetRevision(), lines: strings.Split(doc.GetContent(), "\n")}}
	budget := int64(navigationReadLimit)
	for _, loc := range locations {
		if ctx.Err() != nil {
			return
		}
		view, ok := known[loc.Path]
		if !ok && budget > 0 {
			view = g.readNavigationPreview(ctx, sess, loc.Path, &budget)
			known[loc.Path] = view
		}
		target := view.location(loc)
		if target == nil {
			out.Incomplete = true
			continue
		}
		out.Locations = append(out.Locations, target)
	}
}

func (g *Gateway) readNavigationPreview(ctx context.Context, sess *clefpb.Session, path string, budget *int64) navigationPreview {
	doc, err := g.toolDocument(ctx, sess, path, "")
	if err != nil {
		return navigationPreview{}
	}
	*budget -= max(minNavigationCharge, doc.GetTotalSize())
	return navigationPreview{revision: doc.GetRevision(), lines: strings.Split(doc.GetContent(), "\n")}
}

func (v navigationPreview) location(loc navigation.Location) *clefpb.CodeLocation {
	if int(loc.End.Line) >= len(v.lines) || int(loc.Start.Line) >= len(v.lines) {
		return nil
	}
	if _, ok := navigation.Offset(strings.TrimSuffix(v.lines[loc.End.Line], "\r"), loc.End.Character); !ok {
		return nil
	}
	preview, ok := navigation.Preview(v.lines[loc.Start.Line], loc)
	if !ok {
		return nil
	}
	return &clefpb.CodeLocation{Path: loc.Path, Revision: v.revision, Preview: preview.Text, PreviewStartCharacter: preview.Start, Usage: preview.Usage, Line: loc.Start.Line, Character: loc.Start.Character, EndLine: loc.End.Line, EndCharacter: loc.End.Character}
}
