---------------------------- MODULE ProjectBatch ----------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES grant, limit, changed, open, charged, reserved, running, held, finished, origin, newer
parent == <<origin, newer>>
policy == <<grant, limit, changed, open, parent>>
work == <<charged, reserved, running, held, finished>>
vars == <<policy, work>>
Ids == 1..3
Busy == reserved \cup running \cup held
Used == Busy \cup finished

Init ==
  /\ grant \in 1..2 /\ limit = grant /\ changed = FALSE /\ open = TRUE
  /\ origin = "active" /\ newer = FALSE
  /\ charged = 0 /\ reserved = {} /\ running = {} /\ held = {} /\ finished = {}

Change ==
  /\ ~changed
  /\ limit' = 3 - limit /\ changed' = TRUE
  /\ UNCHANGED <<grant, open, parent, work>>

Reserve(i) ==
  /\ open /\ i \notin Used
  /\ Cardinality(Busy) < limit
  /\ charged < limit
  /\ charged < grant \/ Fault = "raise"
  /\ charged' = charged + 1
  /\ reserved' = reserved \cup {i}
  /\ UNCHANGED <<policy, running, held, finished>>

ReleaseUnsent(i) ==
  /\ i \in reserved
  /\ reserved' = reserved \ {i}
  /\ charged' = charged - 1
  /\ UNCHANGED <<policy, running, held, finished>>

Launch(i) ==
  /\ i \in reserved
  /\ charged <= limit \/ Fault = "lateShrink"
  /\ origin # "stopped" \/ (Fault = "latest" /\ newer)
  /\ reserved' = reserved \ {i}
  /\ running' = running \cup {i}
  /\ UNCHANGED <<policy, charged, held, finished>>

Finish(i) ==
  /\ i \in running
  /\ running' = running \ {i}
  /\ finished' = finished \cup {i}
  /\ charged' = IF Fault = "refund" THEN charged - 1 ELSE charged
  /\ UNCHANGED <<policy, reserved, held>>

Uncertain(i) ==
  /\ i \in running
  /\ running' = running \ {i}
  /\ held' = held \cup {i}
  /\ charged' = IF Fault = "forget" /\ running = {i} /\ reserved = {} THEN 0 ELSE charged
  /\ UNCHANGED <<policy, reserved, finished>>

ConfirmStopped(i) ==
  /\ i \in held
  /\ held' = held \ {i}
  /\ finished' = finished \cup {i}
  /\ UNCHANGED <<policy, charged, reserved, running>>

Close ==
  /\ open
  /\ open' = FALSE
  /\ UNCHANGED <<grant, limit, changed, parent, work>>

EndOrigin ==
  /\ origin = "active"
  /\ open' = FALSE /\ origin' \in {"done", "stopped"}
  /\ UNCHANGED <<grant, limit, changed, newer, work>>

NewTurn ==
  /\ origin # "active" /\ ~newer
  /\ newer' = TRUE
  /\ UNCHANGED <<grant, limit, changed, open, origin, work>>

Next ==
  \/ Change
  \/ Close \/ EndOrigin \/ NewTurn
  \/ \E i \in Ids :
       Reserve(i) \/ ReleaseUnsent(i) \/ Launch(i) \/ Finish(i) \/ Uncertain(i) \/ ConfirmStopped(i)
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ grant \in 1..2 /\ limit \in 1..2 /\ changed \in BOOLEAN /\ open \in BOOLEAN
  /\ origin \in {"active", "done", "stopped"} /\ newer \in BOOLEAN
  /\ charged \in 0..3
  /\ Used \subseteq Ids
  /\ Cardinality(Used) = Cardinality(reserved) + Cardinality(running) +
                         Cardinality(held) + Cardinality(finished)
Conserved == charged = Cardinality(Used)
BoundedGrant == Cardinality(Used) <= grant
LaunchLimit == [][running' \ running # {} => charged <= limit]_vars
OnlyUnsentRefund == [][charged' < charged => reserved' \subseteq reserved /\ reserved' # reserved /\ running' = running]_vars
OriginalReceipt == [][origin = "stopped" => running' \subseteq running]_vars
ClosedAdmission == [][~open => Used' \subseteq Used]_vars

ReachCanceledQueue == ~(newer /\ origin = "stopped" /\ reserved # {})
ReachFast == ~(open /\ Busy = {} /\ Cardinality(finished) = grant)
ReachInspect == ~(open /\ held # {} /\ limit > grant)
ReachLateChange == ~(reserved # {} /\ charged > limit)
ReachClosedReceipt == ~(~open /\ held = {} /\ finished # {})
=============================================================================
