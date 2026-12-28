------------------------- MODULE CoordinationWave -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
  Threads,
  Policies,
  MaxWaveDepth,
  MaxQueuedWakeups,
  MaxThreadsPerWave

VARIABLES
  pending,
  completed,
  reported,
  policy,
  waveDepth,
  queuedWakeups,
  paused,
  proposal,
  selected,
  approved,
  starts

wave == <<pending, completed, reported, policy, waveDepth, queuedWakeups, paused>>
review == <<proposal, selected, approved, starts>>
vars == <<wave, review>>

TypeOK ==
  /\ pending \subseteq Threads
  /\ completed \subseteq Threads
  /\ reported \subseteq Threads
  /\ policy \in Policies
  /\ waveDepth \in 0..MaxWaveDepth
  /\ queuedWakeups \in 0..MaxQueuedWakeups
  /\ paused \in BOOLEAN
  /\ proposal \in {"draft", "ready", "expired"}
  /\ selected \subseteq Threads
  /\ approved \subseteq Threads
  /\ starts \in [Threads -> Nat]

OnlyApprovedStarts ==
  /\ selected \subseteq approved
  /\ selected # {} => proposal = "ready"
  /\ \A t \in Threads : starts[t] > 0 => t \in approved

AtMostOnce ==
  \A t \in Threads : starts[t] <= 1

DisjointPendingCompleted ==
  pending \cap completed = {}

NoDoubleReportInWave ==
  reported \cap (pending \cup completed) = {}

BoundedWaveDepth ==
  waveDepth <= MaxWaveDepth

BoundedWaveConcurrency ==
  Cardinality(pending) <= MaxThreadsPerWave

PausedOnlyAtBudgetLimit ==
  paused => waveDepth = MaxWaveDepth

IdleWaveHasNoReported ==
  (pending = {} /\ completed = {}) => reported = {}

Init ==
  /\ pending = {}
  /\ completed = {}
  /\ reported = {}
  /\ policy = "all_done"
  /\ waveDepth = 0
  /\ queuedWakeups = 0
  /\ paused = FALSE
  /\ proposal = "draft"
  /\ selected = {}
  /\ approved = {}
  /\ starts = [t \in Threads |-> 0]

StartOrJoinWave(batch, p) ==
  /\ batch \subseteq Threads
  /\ batch # {}
  /\ p \in Policies
  /\ batch \cap (pending \cup completed \cup reported) = {}
  /\ Cardinality(pending \cup batch) <= MaxThreadsPerWave
  /\ IF pending = {} /\ completed = {}
       THEN /\ pending' = batch
            /\ completed' = {}
            /\ reported' = {}
            /\ policy' = p
       ELSE /\ p = policy
            /\ pending' = pending \cup batch
            /\ completed' = completed
            /\ reported' = reported
            /\ UNCHANGED policy
  /\ UNCHANGED <<waveDepth, queuedWakeups, paused>>

ShouldDrain(pol, nextPending, isFailure) ==
  \/ pol = "each_done"
  \/ (pol = "failure_or_all_done" /\ (isFailure \/ nextPending = {}))
  \/ (pol = "all_done" /\ nextPending = {})

CompleteThread(t, isFailure) ==
  /\ t \in pending
  /\ LET nextPending == pending \ {t}
         nextCompleted == completed \cup {t}
     IN IF ShouldDrain(policy, nextPending, isFailure)
          THEN /\ pending' = nextPending
               /\ completed' = {}
               /\ reported' = IF nextPending = {} THEN {} ELSE reported \cup nextCompleted
               /\ IF waveDepth < MaxWaveDepth
                    THEN /\ waveDepth' = waveDepth + 1
                         /\ queuedWakeups' = IF queuedWakeups < MaxQueuedWakeups
                                               THEN queuedWakeups + 1
                                               ELSE MaxQueuedWakeups
                         /\ paused' = paused
                    ELSE /\ waveDepth' = waveDepth
                         /\ queuedWakeups' = queuedWakeups
                         /\ paused' = TRUE
          ELSE /\ pending' = nextPending
               /\ completed' = nextCompleted
               /\ UNCHANGED <<reported, waveDepth, queuedWakeups, paused>>
  /\ UNCHANGED policy

DaemonRestartRecover ==
  /\ pending # {}
  /\ pending' = {}
  /\ completed' = {}
  /\ reported' = {}
  /\ queuedWakeups' = IF queuedWakeups < MaxQueuedWakeups
                        THEN queuedWakeups + 1
                        ELSE MaxQueuedWakeups
  /\ UNCHANGED <<policy, waveDepth, paused>>

ConsumeWakeup ==
  /\ queuedWakeups > 0
  /\ queuedWakeups' = queuedWakeups - 1
  /\ UNCHANGED <<pending, completed, reported, policy, waveDepth, paused>>

UserSendReset ==
  /\ (waveDepth > 0 \/ queuedWakeups > 0 \/ paused)
  /\ waveDepth' = 0
  /\ queuedWakeups' = 0
  /\ paused' = FALSE
  /\ UNCHANGED <<pending, completed, reported, policy>>

FinishReview ==
  /\ proposal = "draft"
  /\ proposal' \in {"ready", "expired"}
  /\ UNCHANGED <<wave, selected, approved, starts>>

Confirm(batch) ==
  /\ proposal = "ready"
  /\ selected = {}
  /\ batch # {}
  /\ Cardinality(batch) <= MaxThreadsPerWave
  /\ batch \cap approved = {}
  /\ selected' = batch
  /\ approved' = approved \cup batch
  /\ UNCHANGED <<wave, proposal, starts>>

DispatchSelected ==
  /\ proposal = "ready"
  /\ StartOrJoinWave(selected, "all_done")
  /\ starts' = [t \in Threads |-> IF t \in selected THEN starts[t] + 1 ELSE starts[t]]
  /\ selected' = {}
  /\ UNCHANGED <<proposal, approved>>

ExpireReview ==
  /\ proposal # "expired"
  /\ proposal' = "expired"
  /\ selected' = {}
  /\ UNCHANGED <<wave, approved, starts>>

Recover ==
  /\ DaemonRestartRecover
  /\ proposal' = IF proposal = "draft" THEN "expired" ELSE proposal
  /\ selected' = {}
  /\ UNCHANGED <<approved, starts>>

Next ==
  \/ /\ \/ \E t \in Threads, p \in Policies : StartOrJoinWave({t}, p)
        \/ \E t \in Threads, isFailure \in BOOLEAN : CompleteThread(t, isFailure)
        \/ ConsumeWakeup
        \/ UserSendReset
     /\ UNCHANGED review
  \/ FinishReview
  \/ \E batch \in SUBSET Threads : Confirm(batch)
  \/ DispatchSelected
  \/ ExpireReview
  \/ Recover

Spec == Init /\ [][Next]_vars

=============================================================================
