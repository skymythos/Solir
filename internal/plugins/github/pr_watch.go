package github

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
)

type watchReadKey struct {
	ref   PRRef
	token string
}

type watchRead struct {
	status PRStatus
	err    error
}

type refreshPurpose uint8

const (
	observeOnly refreshPurpose = iota
	scheduledRefresh
	explicitSync
)

type watchSweep struct {
	observers map[string]ThreadObserver
	reads     map[watchReadKey]watchRead
	purpose   refreshPurpose
	repairs   map[watchReadKey]repairRead
	epoch     uint64
}

func (r *Runtime) PollOnce(ctx context.Context) (int, error) {
	return r.pollWatches(ctx, observeOnly)
}

func (r *Runtime) pollWatches(ctx context.Context, purpose refreshPurpose) (int, error) {
	if r.cfg.BridgeIndex == nil || r.defaultWatchMode() == "off" {
		return 0, nil
	}
	select {
	case <-ctx.Done():
		return 0, ctx.Err()
	case r.pollGate <- struct{}{}:
		defer func() { <-r.pollGate }()
	}
	refs, err := r.cfg.BridgeIndex.ListAllPRSessionRefs()
	if err != nil {
		return 0, err
	}
	sweep := watchSweep{
		reads: make(map[watchReadKey]watchRead), purpose: purpose,
		observers: r.threadObservers(refs),
		repairs:   make(map[watchReadKey]repairRead), epoch: r.repairGeneration(),
	}
	updated := 0
	var failures []error
	for _, sub := range refs {
		if err := ctx.Err(); err != nil {
			return updated, err
		}
		if normalizeWatchMode(sub.Mode, r.defaultWatchMode()) == "off" {
			continue
		}
		changed, err := r.pollSubscriber(ctx, sweep, sub)
		if err != nil {
			failures = append(failures, err)
		}
		if changed {
			updated++
		}
	}
	return updated, errors.Join(failures...)
}

func (r *Runtime) pollSubscriber(ctx context.Context, sweep watchSweep, sub bridgeindex.PRSessionRef) (bool, error) {
	ref := PRRef{Host: NormalizeHost(sub.Host), Owner: sub.Owner, Repo: sub.Repo, Number: sub.Number, URL: sub.PRURL}
	token, err := r.requireToken(ctx, ref.Host)
	if err != nil {
		return false, err
	}
	key := watchReadKey{ref, token}
	read, ok := sweep.reads[key]
	if !ok {
		read.status, read.err = r.client.GetPRStatus(ctx, ref, token)
		read.status.Checks = nil
		sweep.reads[key] = read
	}
	if read.err != nil {
		return false, read.err
	}
	return r.reconcileSubscriber(ctx, key, sub, read.status, sweep)
}

func (r *Runtime) authorizeWatch(ctx context.Context, key watchReadKey) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	current, err := r.requireToken(ctx, key.ref.Host)
	if err != nil {
		return err
	}
	if current != key.token || r.defaultWatchMode() == "off" {
		return errors.New("GitHub watch authorization changed")
	}
	return nil
}

func (r *Runtime) reconcileSubscriber(ctx context.Context, key watchReadKey, sub bridgeindex.PRSessionRef, st PRStatus, sweep watchSweep) (bool, error) {
	delivered := false
	for r.cfg.OnPRWatchEvent != nil && (sub.Watch.Pending != nil || sub.Watch.DeliveredSignature != st.Signature) {
		if err := r.authorizeWatch(ctx, key); err != nil {
			return delivered, err
		}
		var ok bool
		var err error
		if sub.Watch.Pending == nil {
			sub, ok, err = r.cfg.BridgeIndex.StagePRNotice(sub, bridgeindex.PRNotice{
				Mode: normalizeWatchMode(sub.Mode, r.defaultWatchMode()), Signature: st.Signature, HeadSHA: st.HeadSHA, State: st.State, Merged: st.Merged,
				Mergeable: st.Mergeable, ReviewDecision: st.ReviewDecision, ChecksState: st.ChecksState,
			})
			if err != nil || !ok {
				return delivered, err
			}
		}
		sub, ok, err = r.deliverNotice(ctx, key.ref, sub)
		if err != nil || !ok {
			return delivered, err
		}
		delivered = true
	}
	if err := r.observeThread(ctx, key, sub, st, sweep.observers[sub.SessionID]); err != nil {
		return delivered, err
	}
	return delivered, r.afterObservation(ctx, key, sub, st, sweep)
}

func (r *Runtime) afterObservation(ctx context.Context, key watchReadKey, sub bridgeindex.PRSessionRef, st PRStatus, sweep watchSweep) error {
	if sweep.purpose == observeOnly {
		return nil
	}
	if sweep.purpose == scheduledRefresh && !st.Merged {
		return r.offerRepair(ctx, key, sub, st, sweep)
	}
	return r.syncObservedMerge(ctx, key, sub, st, sweep.purpose)
}

func (r *Runtime) currentWatch(ctx context.Context, key watchReadKey, sub bridgeindex.PRSessionRef) (bool, error) {
	if err := r.authorizeWatch(ctx, key); err != nil {
		return false, err
	}
	return r.cfg.BridgeIndex.PRWatchCurrent(sub)
}

func (r *Runtime) syncObservedMerge(ctx context.Context, key watchReadKey, sub bridgeindex.PRSessionRef, st PRStatus, purpose refreshPurpose) error {
	if !st.Merged || !r.autoSyncMerged() || r.cfg.OnPRMerged == nil {
		return nil
	}
	valid, err := r.currentWatch(ctx, key, sub)
	if err != nil || !valid {
		return err
	}
	if purpose != explicitSync && (r.defaultWatchMode() != activeWatch || normalizeWatchMode(sub.Mode, passiveWatch) != activeWatch) {
		return nil
	}
	r.maybeEmitPRMerged(sub.SessionID, key.ref, st)
	return nil
}

func (r *Runtime) deliverNotice(ctx context.Context, ref PRRef, sub bridgeindex.PRSessionRef) (bridgeindex.PRSessionRef, bool, error) {
	if err := ctx.Err(); err != nil {
		return sub, false, err
	}
	valid, err := r.cfg.BridgeIndex.PRWatchCurrent(sub)
	if err != nil || !valid {
		return sub, false, err
	}
	n := sub.Watch.Pending
	key := fmt.Sprintf("%q:%q:%d:%s", sub.SessionID, ref.URL, sub.Watch.PendingRevision, n.Signature)
	event := PRWatchEvent{
		NoticeID:  fmt.Sprintf("pr-watch-%x", sha256.Sum256([]byte(key))),
		SessionID: sub.SessionID, Ref: ref, PreviousSignature: sub.Watch.DeliveredSignature,
		Mode: normalizeWatchMode(n.Mode, normalizeWatchMode(sub.Mode, r.defaultWatchMode())),
		CurrentStatus: PRStatus{
			URL: ref.URL, State: n.State, Merged: n.Merged, HeadSHA: n.HeadSHA,
			Mergeable: n.Mergeable, ReviewDecision: n.ReviewDecision, ChecksState: n.ChecksState,
			Signature: n.Signature,
		},
	}
	if err := r.cfg.OnPRWatchEvent(event); err != nil {
		return sub, false, err
	}
	return r.cfg.BridgeIndex.ConfirmPRNotice(sub)
}

func (ev PRWatchEvent) Message() string {
	state := ev.CurrentStatus.State
	if ev.CurrentStatus.Merged {
		state = githubMerged
	}
	return fmt.Sprintf(
		"PR Watch [%s]: %s/%s#%d (%s) state=%s mergeable=%s review=%s remote-head=%s remote-checks=%s",
		ev.Mode,
		ev.Ref.Owner,
		ev.Ref.Repo,
		ev.Ref.Number,
		ev.Ref.URL,
		state,
		ev.CurrentStatus.Mergeable,
		ev.CurrentStatus.ReviewDecision, ev.CurrentStatus.HeadSHA, ev.CurrentStatus.ChecksState,
	)
}
