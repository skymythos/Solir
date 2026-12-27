package clef

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"path/filepath"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const (
	maxViewerReceipts     = 128
	viewerReceiptLifetime = 5 * time.Minute
	minExtensionBytes     = 2
	maxExtensionBytes     = 32
	maxActiveViewers      = 4
)

const (
	viewerStale         = "stale"
	viewerActionBuiltin = "builtin"
	viewerUnavailable   = "unavailable"
	viewerFailed        = "failed"
	viewerReady         = "ready"
	viewerActionInspect = "inspect"
	viewerBuiltin       = "builtin"
	viewerBusy          = "busy"
	viewerActionOpen    = "open"
	viewerActionCommit  = "commit"
	viewerAsk           = "ask"
	viewerCommitted     = "committed"
)

type viewerRequest = clefpb.FileViewerRequest
type viewerResponse = clefpb.FileViewerResponse

type viewerPreference struct {
	Handler    string
	Always     bool
	Generation uint64
}

type viewerReceipt struct {
	subject    string
	expires    time.Time
	preference viewerPreference
}

type viewerSelection struct {
	peer      *peerConn
	request   *viewerRequest
	extension string
	settings  string
	digest    [sha256.Size]byte
	current   viewerPreference
	next      viewerPreference
}

func (s *viewerSelection) subject(action string) string {
	in := s.request
	return workbenchKey(action, in.GetProjectId(), in.GetSessionId(), in.GetPath(), in.GetRevision(), s.next.Handler, string(s.digest[:]))
}

func (s *viewerSelection) issue(action string) string {
	list := s.peer.viewerReceipts
	if list == nil {
		list = make(map[string]viewerReceipt)
		s.peer.viewerReceipts = list
	}
	now := time.Now()
	for id, token := range list {
		if !now.Before(token.expires) {
			delete(list, id)
		}
	}
	if len(list) >= maxViewerReceipts {
		return ""
	}
	key := rand.Text()
	list[key] = viewerReceipt{s.subject(action), now.Add(viewerReceiptLifetime), s.next}
	return key
}

func (s *viewerSelection) consume() bool {
	in := s.request
	token, ok := s.peer.viewerReceipts[in.GetReceipt()]
	if !ok || token.subject != s.subject(in.GetAction()) {
		return false
	}
	delete(s.peer.viewerReceipts, in.GetReceipt())
	if !time.Now().Before(token.expires) || token.preference.Generation != s.current.Generation {
		return false
	}
	s.next = token.preference
	return true
}

func (g *Gateway) opFileViewer(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, protectedReview()
	}
	var in viewerRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sess, err := g.localToolCopy(in.GetProjectId(), in.GetSessionId())
	if err != nil || in.GetRevision() == "" {
		return nil, protectedReview()
	}
	out := &viewerResponse{Revision: in.GetRevision(), Status: viewerStale}
	ext := strings.ToLower(filepath.Ext(in.GetPath()))
	if len(ext) < minExtensionBytes || len(ext) > maxExtensionBytes {
		return out, nil
	}
	s := viewerSelection{peer: conn, request: &in, extension: ext, settings: g.workbenchPath("viewer-" + workbenchKey(ext))}
	if in.GetAction() == viewerActionBuiltin {
		_, err := g.selectViewer(&s, out)
		return out, err
	}
	data, err := g.viewerData(ctx, sess, &in)
	if err != nil {
		return out, nil
	}
	s.digest = sha256.Sum256(data)
	run, err := g.selectViewer(&s, out)
	if err != nil || !run {
		return out, err
	}
	defer g.releaseViewer()
	return g.renderViewer(ctx, &s, data, out)
}

func (g *Gateway) viewerData(ctx context.Context, sess *clefpb.Session, in *viewerRequest) ([]byte, error) {
	doc, err := g.readToolFile(ctx, sess, in.GetPath(), in.GetRevision(), true)
	if err != nil {
		return nil, err
	}
	if doc.GetIsBinary() {
		return doc.GetRawBytes(), nil
	}
	return []byte(doc.GetContent()), nil
}

func (g *Gateway) renderViewer(ctx context.Context, s *viewerSelection, data []byte, out *viewerResponse) (proto.Message, error) {
	in := s.request
	format, content, err := g.pluginsReg.ViewFile(ctx, s.next.Handler, s.extension, data)
	if errors.Is(err, sandbox.ErrOfflineUnavailable) {
		out.Status = viewerUnavailable
		return out, nil
	}
	if err != nil || g.scrubber.ScrubString(content) != content {
		out.Status = viewerFailed
		return out, nil
	}
	sess, err := g.localToolCopy(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return out, nil
	}
	if latest, err := g.viewerData(ctx, sess, in); err != nil || sha256.Sum256(latest) != s.digest {
		return out, nil
	}
	if err := g.finishViewer(s, out); err != nil {
		return nil, err
	}
	if out.GetStatus() == viewerReady {
		out.Format, out.Content = format, content
	}
	return out, nil
}

func (g *Gateway) viewerChoice(s *viewerSelection) string {
	in := s.request
	if in.GetAction() != viewerActionInspect || in.GetHandler() != "" {
		return in.GetHandler()
	}
	if s.current.Generation > 0 && s.current.Handler == "" {
		return ""
	}
	return g.pluginsReg.SuggestedViewer(s.extension, s.current.Handler)
}

func (g *Gateway) selectViewer(s *viewerSelection, out *viewerResponse) (bool, error) {
	g.viewerMu.Lock()
	defer g.viewerMu.Unlock()
	if err := readToolOptions(s.settings, &s.current); err != nil {
		return false, err
	}
	in := s.request
	if in.GetAction() == viewerActionBuiltin {
		out.Status = viewerBuiltin
		return false, statefile.WriteJSON(s.settings, viewerPreference{Generation: s.current.Generation + 1})
	}
	s.next = viewerPreference{Handler: g.viewerChoice(s), Generation: s.current.Generation}
	if !g.pluginsReg.HasViewer(s.next.Handler, s.extension) {
		out.Status = viewerUnavailable
		if in.GetAction() == viewerActionInspect && in.GetHandler() == "" {
			out.Status = viewerBuiltin
		}
		return false, nil
	}
	out.Handler = s.next.Handler
	out.Preference = s.current.Handler
	ok, err := s.authorize(out)
	if err != nil || !ok {
		return false, err
	}
	if g.activeViewers >= maxActiveViewers {
		out.Status = viewerBusy
		return false, nil
	}
	g.activeViewers++
	return true, nil
}

func (s *viewerSelection) authorize(out *viewerResponse) (bool, error) {
	in := s.request
	switch in.GetAction() {
	case viewerActionInspect:
		if s.current.Always && s.current.Handler == s.next.Handler {
			s.next = s.current
			return true, nil
		}
		out.Receipt = s.issue("open")
		out.Status = viewerAsk
		if out.GetReceipt() == "" {
			out.Status = viewerBusy
		}
	case viewerActionOpen:
		if (in.GetGrant() == "once" || in.GetGrant() == "always") && s.consume() {
			s.next.Always = in.GetGrant() == "always"
			return true, nil
		}
	case viewerActionCommit:
		if s.consume() {
			s.next.Generation++
			out.Status = viewerCommitted
			out.Preference = s.next.Handler
			return false, statefile.WriteJSON(s.settings, s.next)
		}
	}
	return false, nil
}

func (g *Gateway) releaseViewer() {
	g.viewerMu.Lock()
	defer g.viewerMu.Unlock()
	g.activeViewers--
}

func (g *Gateway) finishViewer(s *viewerSelection, out *viewerResponse) error {
	g.viewerMu.Lock()
	defer g.viewerMu.Unlock()
	var current viewerPreference
	if err := readToolOptions(s.settings, &current); err != nil {
		return err
	}
	if current != s.current || !g.pluginsReg.HasViewer(s.next.Handler, s.extension) {
		return nil
	}
	if s.next.Always && s.next != s.current {
		out.Receipt = s.issue("commit")
		if out.GetReceipt() == "" {
			out.Status = viewerBusy
			return nil
		}
	}
	out.Status = viewerReady
	return nil
}
