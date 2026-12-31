package github

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
)

type RepairCandidate struct {
	SessionID                    string
	Ref                          PRRef
	HeadSHA, EventID, Kind, Text string
	Recheck                      func(context.Context) error
}

type repairEvent struct {
	kind, id, text string
}

type repairRead struct {
	event repairEvent
	err   error
}

type repairScope struct {
	sub        bridgeindex.PRSessionRef
	ref        PRRef
	head       string
	credential [sha256.Size]byte
	epoch      uint64
}

var errStaleRepair = errors.New("GitHub repair source is no longer current")
var repairSHA = regexp.MustCompile("^[a-f0-9]{40}$")

func (r *Runtime) repairGeneration() uint64 {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.repairEpoch
}

func (r *Runtime) repairActive(scope repairScope) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.repairEpoch == scope.epoch && normalizeWatchMode(r.config["pr_watch_mode"], passiveWatch) == activeWatch && normalizeWatchMode(scope.sub.Mode, passiveWatch) == activeWatch
}

func (s PRStatus) RepairOpen() bool {
	return s.State == githubOpen && !s.Merged && knownFalse(s.draft) && knownFalse(s.crossRepository) && !s.inMergeQueue && !s.autoMerge && repairSHA.MatchString(s.HeadSHA) && strings.Trim(s.HeadSHA, "0") != ""
}

func (r *Runtime) offerRepair(ctx context.Context, key watchReadKey, sub bridgeindex.PRSessionRef, st PRStatus, sweep watchSweep) error {
	if r.cfg.OnRepairCandidate == nil || r.cfg.RepairEnabled == nil || !st.RepairOpen() {
		return nil
	}
	scope := repairScope{sub: sub, ref: key.ref, head: st.HeadSHA, credential: sha256.Sum256([]byte(key.token)), epoch: sweep.epoch}
	ref, err := ParsePRRef(sub.PRURL, sub.Host)
	if err != nil || ref != key.ref || !r.repairActive(scope) {
		return nil
	}
	valid, err := r.currentWatch(ctx, key, sub)
	if err != nil || !valid {
		return err
	}
	if !r.cfg.RepairEnabled(sub.SessionID, sub.PRURL, st.HeadSHA) {
		return nil
	}
	read := r.readRepair(ctx, key, scope.head, sweep)
	if read.err != nil || read.event.id == "" {
		return read.err
	}
	return r.emitRepair(ctx, scope, read.event)
}

func (r *Runtime) readRepair(ctx context.Context, key watchReadKey, head string, sweep watchSweep) repairRead {
	read, ok := sweep.repairs[key]
	if !ok {
		read.event, read.err = r.client.repairSource(ctx, key, head)
		sweep.repairs[key] = read
	}
	return read
}

func (r *Runtime) repairKey(ctx context.Context, scope repairScope) (watchReadKey, error) {
	if err := ctx.Err(); err != nil {
		return watchReadKey{}, err
	}
	token, err := r.requireToken(ctx, scope.ref.Host)
	if err != nil || sha256.Sum256([]byte(token)) != scope.credential || !r.repairActive(scope) {
		return watchReadKey{}, errStaleRepair
	}
	current, err := r.cfg.BridgeIndex.PRWatchCurrent(scope.sub)
	if err != nil || !current {
		return watchReadKey{}, errStaleRepair
	}
	return watchReadKey{ref: scope.ref, token: token}, ctx.Err()
}

func (r *Runtime) emitRepair(ctx context.Context, scope repairScope, event repairEvent) error {
	if _, err := r.repairKey(ctx, scope); err != nil {
		return err
	}
	identity := fmt.Sprintf("%q:%q:%q:%q", strings.ToLower(scope.ref.URL), scope.head, event.kind, event.id)
	return r.cfg.OnRepairCandidate(ctx, RepairCandidate{
		SessionID: scope.sub.SessionID, Ref: scope.ref, HeadSHA: scope.head, Kind: event.kind, Text: event.text,
		EventID: fmt.Sprintf("pr-repair-%x", sha256.Sum256([]byte(identity))),
		Recheck: func(check context.Context) error {
			key, err := r.repairKey(check, scope)
			if err != nil {
				return err
			}
			current, err := r.client.repairSource(check, key, scope.head)
			if err != nil {
				return err
			}
			if current != event {
				return errStaleRepair
			}
			_, err = r.repairKey(check, scope)
			return err
		},
	})
}
