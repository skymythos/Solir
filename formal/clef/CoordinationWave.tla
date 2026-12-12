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
  paused

vars == <<pending, completed, reported, policy, waveDepth, queuedWakeups, paused>>

TypeOK ==
  /\ pending \subseteq Threads
  /\ completed \subseteq Threads
  /\ reported \subseteq Threads
  /\ policy \in Policies
  /\ waveDepth \in 0..MaxWaveDepth
  /\ queuedWakeups \in 0..MaxQueuedWakeups
  /\ paused \in BOOLEAN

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

StartOrJoinWave(t, p) ==
  /\ t \in Threads
  /\ p \in Policies
  /\ t \notin (pending \cup completed \cup reported)
  /\ Cardinality(pending) < MaxThreadsPerWave
  /\ IF pending = {} /\ completed = {}
       THEN /\ pending' = {t}
            /\ completed' = {}
            /\ reported' = {}
            /\ policy' = p
       ELSE /\ p = policy
            /\ pending' = pending \cup {t}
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

Next ==
  \/ \E t \in Threads, p \in Policies : StartOrJoinWave(t, p)
  \/ \E t \in Threads, isFailure \in BOOLEAN : CompleteThread(t, isFailure)
  \/ DaemonRestartRecover
  \/ ConsumeWakeup
  \/ UserSendReset

Spec == Init /\ [][Next]_vars

=============================================================================
