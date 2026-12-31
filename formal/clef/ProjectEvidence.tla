-------------------------- MODULE ProjectEvidence --------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES run, patch, script, proof, revision, required, checks, subscribed, notified, seen
local == <<run, patch, script, proof>>
remote == <<revision, required, checks>>
readers == <<subscribed, notified, seen>>
vars == <<local, remote, readers>>
Readers == {1, 2}
Checks == {1, 2}
Head(r) == IF r = 3 THEN 2 ELSE r

Init ==
  /\ run = 1 /\ patch \in BOOLEAN /\ script \in BOOLEAN /\ proof = 0
  /\ revision = 1 /\ required \in {{}, Checks}
  /\ checks = [k \in Checks |-> 0]
  /\ subscribed = {} /\ notified = {} /\ seen = FALSE

Edit ==
  /\ run = 1 /\ run' = 2
  /\ patch' \in BOOLEAN /\ script' \in BOOLEAN
  /\ UNCHANGED <<proof, remote, readers>>

LocalTest ==
  /\ proof # run
  /\ (patch /\ script) \/ Fault = "empty"
  /\ proof' = run
  /\ UNCHANGED <<run, patch, script, remote, readers>>

NextRevision ==
  /\ revision < 3 /\ revision' = revision + 1
  /\ notified' = {} /\ seen' = FALSE
  /\ UNCHANGED <<local, required, checks, subscribed>>

Success(k, r) ==
  /\ r = revision \/ Fault = "late"
  /\ checks[k] # r
  /\ checks' = [checks EXCEPT ![k] = r]
  /\ UNCHANGED <<local, revision, required, readers>>

Join(i) ==
  /\ i \notin subscribed /\ subscribed' = subscribed \cup {i}
  /\ UNCHANGED <<local, remote, notified, seen>>

Poll(i) ==
  /\ i \in subscribed /\ i \notin notified
  /\ Fault # "shared" \/ ~seen
  /\ seen' = TRUE /\ notified' = notified \cup {i}
  /\ UNCHANGED <<local, remote, subscribed>>

Next ==
  \/ Edit \/ LocalTest \/ NextRevision
  \/ \E k \in Checks, r \in 1..revision : Success(k, r)
  \/ \E i \in Readers : Join(i) \/ Poll(i)
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars /\ (\A i \in Readers : WF_vars(Poll(i)))

Local ==
  \/ proof = run
  \/ Fault = "oldrun" /\ proof # 0
  \/ Fault = "missing" /\ proof = 0
Remote ==
  \/ Fault = "mix" /\ Local
  \/ /\ required # {} \/ Fault = "vacuous"
     /\ \A k \in required :
          \/ checks[k] = revision
          \/ Fault = "rerun" /\ Head(checks[k]) = Head(revision)
          \/ Fault = "name" /\ checks[1] = revision
          \/ Fault = "oldci" /\ checks[k] # 0

TypeOK ==
  /\ run \in 1..2 /\ proof \in 0..run /\ patch \in BOOLEAN /\ script \in BOOLEAN
  /\ revision \in 1..3 /\ required \subseteq Checks /\ checks \in [Checks -> 0..revision]
  /\ notified \subseteq subscribed /\ subscribed \subseteq Readers /\ seen \in BOOLEAN
Sound ==
  /\ Local => proof = run /\ patch /\ script
  /\ Remote => required # {} /\ (\A k \in required : checks[k] = revision)
Current ==
  [][\A k \in Checks : checks[k] # checks'[k] => checks'[k] = revision]_vars
PerReader ==
  \A i \in Readers : i \in subscribed ~> i \in notified

ReachBoth == notified # Readers
ReachMixed == ~(Local /\ ~Remote /\ required # {} /\ checks[1] = revision)
ReachCurrent == ~(Remote /\ revision = 3)
=============================================================================
