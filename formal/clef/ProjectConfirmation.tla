------------------------ MODULE ProjectConfirmation ------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES run, live, latest, answers, pending, shown, clicked, merges
system == <<run, live>>
queries == <<latest, answers, pending, shown>>
vars == <<system, queries, clicked, merges>>
Requests == 1..2

Init ==
  /\ run = 1 /\ live = TRUE /\ latest = 0
  /\ answers = [r \in Requests |-> 0] /\ pending = {}
  /\ shown = 0 /\ clicked = 0 /\ merges = 0

Replace ==
  /\ run = 1 /\ merges = 0
  /\ run' = 2 /\ live' = TRUE
  /\ UNCHANGED <<queries, clicked, merges>>

Drift ==
  /\ live /\ live' = FALSE
  /\ UNCHANGED <<run, queries, clicked, merges>>

Refresh ==
  /\ latest < 2
  /\ latest' = latest + 1
  /\ answers' = [answers EXCEPT ![latest + 1] = IF live THEN run ELSE 0]
  /\ pending' = pending \cup {latest + 1}
  /\ shown' = IF Fault = "retain" THEN shown ELSE 0
  /\ UNCHANGED <<system, clicked, merges>>

Deliver(r) ==
  /\ r \in pending
  /\ pending' = pending \ {r}
  /\ shown' = IF r = latest \/ Fault = "late" THEN answers[r] ELSE shown
  /\ UNCHANGED <<system, latest, answers, clicked, merges>>

Click ==
  /\ clicked = 0 /\ shown > 0
  /\ shown = run \/ Fault = "wrongView"
  /\ clicked' = shown
  /\ UNCHANGED <<system, queries, merges>>

Commit ==
  /\ clicked > 0
  /\ clicked = run \/ Fault = "commitOnly"
  /\ live \/ Fault = "stale"
  /\ merges = 0 \/ Fault = "replay"
  /\ merges' = merges + 1
  /\ UNCHANGED <<system, queries, clicked>>

Next ==
  \/ Replace \/ Drift \/ Refresh \/ Click \/ Commit
  \/ \E r \in Requests : Deliver(r)
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ run \in 1..2 /\ live \in BOOLEAN /\ latest \in 0..2
  /\ answers \in [Requests -> 0..2] /\ pending \subseteq 1..latest
  /\ shown \in 0..2 /\ clicked \in 0..2 /\ merges \in Nat
Fresh ==
  shown > 0 => latest > 0 /\ latest \notin pending /\ shown = answers[latest]
AtMostOnce == merges <= 1
ConfirmCurrent == [][clicked' # clicked => shown = run]_vars
Recheck == [][merges' > merges => live /\ clicked = run]_vars
ReachMerge == ~(merges = 1 /\ run = 2)
ReachReplaced == ~(run = 2 /\ clicked = 1 /\ merges = 0)
ReachLate == ~(latest = 2 /\ pending = {1} /\ shown = 2)
ReachDrift == ~(clicked = run /\ ~live /\ merges = 0)
=============================================================================
