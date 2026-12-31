------------------------- MODULE CoordinationWave -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Threads, Policies, MaxWaveDepth, MaxQueuedWakeups, MaxThreadsPerWave

VARIABLES pending, completed, reported, policy, waveDepth, wakes, paused,
          proposal, selected, approved, direct, starts, uncertain, held, settled,
          rootMode, binding, applied

wave == <<pending, completed, reported, policy, waveDepth, wakes, paused>>
review == <<proposal, selected, approved, direct, starts>>
outcome == <<uncertain, held, settled>>
authority == <<rootMode, binding, applied>>
vars == <<wave, review, outcome, authority>>

Started == {t \in Threads : starts[t] > 0}
Reserved == (direct \ Started) \cup selected
Modes == {"ask", "auto", "full"}
Defaults == [preference \in Modes |-> preference]
Inherited == [preference \in Modes |-> rootMode]
Occupied == pending \cup selected
Queued == UNION wakes
Idle == pending = {} /\ completed = {}
CanQueue == waveDepth < MaxWaveDepth /\ Cardinality(wakes) < MaxQueuedWakeups

TypeOK ==
  /\ pending \subseteq Threads
  /\ completed \subseteq Threads
  /\ reported \subseteq Threads
  /\ policy \in Policies
  /\ waveDepth \in 0..MaxWaveDepth
  /\ wakes \subseteq (SUBSET Threads) \ {{}}
  /\ Cardinality(wakes) <= MaxQueuedWakeups
  /\ paused \in BOOLEAN
  /\ proposal \in {"draft", "ready", "expired"}
  /\ selected \subseteq Threads
  /\ approved \subseteq Threads
  /\ direct \subseteq Threads
  /\ starts \in [Threads -> Nat]
  /\ uncertain \subseteq pending
  /\ held \subseteq Threads
  /\ settled \subseteq Threads
  /\ rootMode \in Modes
  /\ binding \in {"current", "revoked", "replaced"}
  /\ applied \in [Threads -> [Modes -> Modes]]

InheritedPermission ==
  \A t \in Started, preference \in Modes : applied[t][preference] = rootMode

OnlyApprovedStarts ==
  /\ selected \subseteq approved
  /\ selected # {} => proposal = "ready"
  /\ selected \cap Started = {}
  /\ direct \cap approved = {}
  /\ Started \subseteq approved \cup direct

AtMostOnce == \A t \in Threads : starts[t] <= 1
DisjointPendingCompleted == pending \cap completed = {}
NoDoubleReportInWave ==
  /\ reported \cap (pending \cup completed) = {}
  /\ \A x,y \in wakes : x # y => x \cap y = {}
BoundedWaveDepth == waveDepth <= MaxWaveDepth
BoundedWaveConcurrency == Cardinality(Occupied) <= MaxThreadsPerWave
PausedOnlyAtBudgetLimit == paused => waveDepth = MaxWaveDepth
IdleWaveHasNoReported == Idle => reported = {}

Responsibility ==
  /\ Started = pending \cup completed \cup Queued \cup held \cup settled
  /\ Cardinality(Started) = Cardinality(pending) + Cardinality(completed)
                            + Cardinality(Queued) + Cardinality(held) + Cardinality(settled)

Init ==
  /\ pending = {}
  /\ completed = {}
  /\ reported = {}
  /\ policy = "all_done"
  /\ waveDepth = 0
  /\ wakes = {}
  /\ paused = FALSE
  /\ proposal = "draft"
  /\ selected = {}
  /\ approved = {}
  /\ direct = {}
  /\ starts = [t \in Threads |-> 0]
  /\ uncertain = {}
  /\ held = {}
  /\ settled = {}
  /\ rootMode \in Modes
  /\ binding = "current"
  /\ applied = [t \in Threads |-> Defaults]

InvalidateRoot ==
  /\ binding = "current"
  /\ Reserved # {}
  /\ binding' \in {"revoked", "replaced"}
  /\ UNCHANGED <<rootMode, applied, wave, review, outcome>>

RenewBinding ==
  /\ binding # "current"
  /\ Reserved = {}
  /\ binding' = "current"
  /\ UNCHANGED <<rootMode, applied, wave, review, outcome>>

StartOrJoinWave(batch, p) ==
  /\ binding = "current"
  /\ batch # {}
  /\ batch \cap Started = {}
  /\ uncertain = {}
  /\ Cardinality(Occupied \cup batch) <= MaxThreadsPerWave
  /\ Idle \/ p = policy
  /\ policy' = p
  /\ pending' = pending \cup batch
  /\ starts' = [t \in Threads |-> IF t \in batch THEN starts[t] + 1 ELSE starts[t]]
  /\ applied' = [t \in Threads |-> IF t \in batch THEN Inherited ELSE applied[t]]
  /\ UNCHANGED <<rootMode, binding>>
  /\ UNCHANGED <<completed, reported, waveDepth, wakes, paused, outcome>>

GrantDirect(t) ==
  /\ binding = "current"
  /\ t \notin direct \cup approved
  /\ direct' = direct \cup {t}
  /\ UNCHANGED <<wave, outcome, proposal, selected, approved, starts>>

RevokeDirect(t) ==
  /\ t \in direct \ Started
  /\ direct' = direct \ {t}
  /\ UNCHANGED <<wave, outcome, proposal, selected, approved, starts>>

DispatchDirect(t, p) ==
  /\ t \in direct
  /\ selected = {} \/ p = "all_done"
  /\ StartOrJoinWave({t}, p)
  /\ UNCHANGED <<proposal, selected, approved, direct>>

FinishReview ==
  /\ proposal = "draft"
  /\ proposal' \in {"ready", "expired"}
  /\ UNCHANGED <<wave, outcome, selected, approved, direct, starts>>

Confirm(batch) ==
  /\ binding = "current"
  /\ proposal = "ready"
  /\ selected = {}
  /\ batch # {}
  /\ batch \cap (approved \cup direct) = {}
  /\ uncertain = {}
  /\ Idle \/ policy = "all_done"
  /\ Cardinality(pending \cup batch) <= MaxThreadsPerWave
  /\ selected' = batch
  /\ approved' = approved \cup batch
  /\ UNCHANGED <<wave, outcome, proposal, direct, starts>>

DispatchSelected ==
  /\ proposal = "ready"
  /\ StartOrJoinWave(selected, "all_done")
  /\ selected' = {}
  /\ UNCHANGED <<proposal, approved, direct>>

ExpireReview ==
  /\ proposal # "expired"
  /\ proposal' = "expired"
  /\ selected' = {}
  /\ UNCHANGED <<wave, outcome, approved, direct, starts>>

ShouldDrain(nextPending, isFailure) ==
  \/ policy = "each_done"
  \/ policy = "failure_or_all_done" /\ isFailure
  \/ nextPending = {}

Drain(batch) ==
  /\ completed' = {}
  /\ reported' = IF pending' = {} THEN {} ELSE reported \cup batch
  /\ IF CanQueue
       THEN /\ waveDepth' = waveDepth + 1
            /\ wakes' = wakes \cup {batch}
            /\ UNCHANGED <<held, paused>>
       ELSE /\ held' = held \cup batch
            /\ paused' = (waveDepth = MaxWaveDepth)
            /\ UNCHANGED <<waveDepth, wakes>>

CompleteThread(t, isFailure) ==
  /\ t \in pending \ uncertain
  /\ pending' = pending \ {t}
  /\ IF ShouldDrain(pending', isFailure)
       THEN Drain(completed \cup {t})
       ELSE /\ completed' = completed \cup {t}
            /\ UNCHANGED <<reported, waveDepth, wakes, paused, held>>
  /\ UNCHANGED <<policy, uncertain, settled, review>>

ConsumeWakeup ==
  /\ \E batch \in wakes :
       /\ wakes' = wakes \ {batch}
       /\ settled' = settled \cup batch
  /\ UNCHANGED <<pending, completed, reported, policy, waveDepth, paused, uncertain, held, review, authority>>

UserSendReset ==
  /\ waveDepth > 0
  /\ waveDepth' = 0
  /\ paused' = FALSE
  /\ UNCHANGED <<pending, completed, reported, policy, wakes, outcome, review>>

Recover ==
  /\ Occupied # {} \/ wakes # {} \/ completed # {}
  /\ uncertain' = pending
  /\ held' = held \cup completed \cup Queued
  /\ wakes' = {}
  /\ completed' = {}
  /\ reported' = {}
  /\ selected' = {}
  /\ proposal' = "expired"
  /\ direct' = direct \cap Started
  /\ UNCHANGED <<pending, policy, waveDepth, paused, approved, starts, settled>>

Resolve(t, peer, stopped) ==
  /\ peer = "local_ipc"
  /\ t \in held \/ (t \in uncertain /\ stopped)
  /\ held' = held \ {t}
  /\ pending' = pending \ {t}
  /\ uncertain' = uncertain \ {t}
  /\ settled' = settled \cup {t}
  /\ UNCHANGED <<completed, reported, policy, waveDepth, wakes, paused, review>>

WaveStep ==
  \/ \E t \in Threads : GrantDirect(t) \/ RevokeDirect(t)
  \/ FinishReview
  \/ \E batch \in SUBSET Threads : Confirm(batch)
  \/ ExpireReview
  \/ \E t \in Threads, failed \in BOOLEAN : CompleteThread(t, failed)
  \/ UserSendReset
  \/ Recover
  \/ \E t \in Threads, peer \in {"local_ipc", "paired_p2p"}, stopped \in BOOLEAN :
       Resolve(t, peer, stopped)

Next ==
  \/ WaveStep /\ UNCHANGED authority
  \/ ConsumeWakeup
  \/ InvalidateRoot
  \/ RenewBinding
  \/ \E t \in Threads, p \in Policies : DispatchDirect(t, p)
  \/ DispatchSelected
  \/ Idle /\ wakes = {} /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars /\ WF_vars(ConsumeWakeup)

AuthorizedLaunch ==
  [][\A t \in Threads : starts'[t] > starts[t] =>
       t \in direct \/ (t \in selected \cap approved /\ proposal = "ready")]_vars
CurrentAuthority ==
  [][/\ UNCHANGED rootMode
     /\ binding # "current" => UNCHANGED starts
     /\ binding # "current" /\ binding' = "current" => Reserved = {}
     /\ \A t \in Threads : starts'[t] = starts[t] => applied'[t] = applied[t]]_vars
ResetKeepsQueue ==
  [][waveDepth' < waveDepth => UNCHANGED <<wakes, outcome>>]_vars
WakeProgress ==
  \A t \in Threads : (t \in Queued) ~> (t \in settled \cup held)
=============================================================================
