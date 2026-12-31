package github

import (
	"context"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const githubOpen = "OPEN"

type ThreadObserver func(url string, status PRStatus)

func (r *Runtime) threadObservers(refs []bridgeindex.PRSessionRef) map[string]ThreadObserver {
	if r.cfg.ObserveThread == nil {
		return nil
	}
	bound := make(map[string]ThreadObserver)
	for _, ref := range refs {
		if normalizeWatchMode(ref.Mode, r.defaultWatchMode()) == "off" {
			continue
		}
		if _, exists := bound[ref.SessionID]; !exists {
			bound[ref.SessionID] = r.cfg.ObserveThread(ref.SessionID)
		}
	}
	return bound
}

func (r *Runtime) observeThread(ctx context.Context, key watchReadKey, sub bridgeindex.PRSessionRef, st PRStatus, observe ThreadObserver) error {
	if observe == nil {
		return nil
	}
	valid, err := r.currentWatch(ctx, key, sub)
	if err != nil || !valid {
		return err
	}
	observe(key.ref.URL, st)
	return nil
}

func (s PRStatus) ThreadPhase() clefpb.ThreadPullRequest_Phase {
	if s.Merged && s.State == githubMerged {
		return clefpb.ThreadPullRequest_PHASE_MERGED
	}
	if s.State != githubOpen || s.Merged || s.draft == nil || *s.draft {
		return clefpb.ThreadPullRequest_PHASE_UNSPECIFIED
	}
	if s.inMergeQueue || s.autoMerge && s.ReviewDecision == "APPROVED" {
		return clefpb.ThreadPullRequest_PHASE_LANDING
	}
	if s.ReviewDecision == "REVIEW_REQUIRED" || s.ReviewDecision == "" {
		return clefpb.ThreadPullRequest_PHASE_REVIEW
	}
	return clefpb.ThreadPullRequest_PHASE_UNSPECIFIED
}
