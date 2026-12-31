---------------------------- MODULE ProjectSlots ----------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES version, limit, policyWriter, viewed, ledger, held, grants
policy == <<version, limit, policyWriter>>
allocation == <<ledger, held, grants>>
vars == <<policy, viewed, allocation>>

Windows == {1, 2}
Keys == {1, 2}
Requests == {{1}, {2}, {1, 2}, {1, 3}, {1, 4}}
Target(t) == IF t \in {1, 3} THEN 1 ELSE 2
Origin(t) == IF t = 4 THEN 2 ELSE 1
Targets(batch) == {Target(t) : t \in batch}
Compatible(batch) ==
  /\ Cardinality(Targets(batch)) = Cardinality(batch)
  /\ Cardinality({Origin(t) : t \in batch}) = 1
Occupied == UNION {held[k] : k \in Keys}
Committed == {k \in Keys : ledger[k] # {}}

Init ==
  /\ version = 1 /\ limit \in 1..2 /\ policyWriter = "none"
  /\ viewed = [w \in Windows |-> 0]
  /\ ledger = [k \in Keys |-> {}]
  /\ held = [k \in Keys |-> {}]
  /\ grants = 0

View(w) ==
  /\ viewed[w] # version
  /\ viewed' = [viewed EXCEPT ![w] = version]
  /\ UNCHANGED <<policy, allocation>>

Resize(peer) ==
  /\ version = 1
  /\ peer = "local_ipc" \/ Fault = "paired"
  /\ version' = version + 1
  /\ policyWriter' = peer
  /\ limit' = 3 - limit
  /\ UNCHANGED <<viewed, allocation>>

Reserve(w, k, batch) ==
  /\ viewed[w] # 0
  /\ viewed[w] = version \/ Fault = "oldPolicy"
  /\ ledger[k] = {} \/ Fault = "key"
  /\ Compatible(batch) \/ Fault = "mixed"
  /\ Occupied \cap Targets(batch) = {} \/ Fault = "duplicate"
  /\ Cardinality(Occupied) + Cardinality(batch) <= limit \/ Fault = "snapshot"
  /\ held' = [held EXCEPT ![k] = Targets(batch)]
  /\ ledger' = [ledger EXCEPT ![k] = batch]
  /\ grants' = grants + 1
  /\ viewed' = [viewed EXCEPT ![w] = 0]
  /\ UNCHANGED policy

Release(k, target) ==
  /\ target \in held[k]
  /\ held' = [held EXCEPT ![k] = @ \ {target}]
  /\ UNCHANGED <<policy, viewed, ledger, grants>>

Next ==
  \/ \E w \in Windows : View(w)
  \/ \E peer \in {"local_ipc", "paired_p2p"} : Resize(peer)
  \/ \E w \in Windows, k \in Keys, batch \in Requests : Reserve(w, k, batch)
  \/ \E k \in Keys, target \in {1, 2} : Release(k, target)
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ version \in 1..2 /\ limit \in 1..2
  /\ policyWriter \in {"none", "local_ipc", "paired_p2p"}
  /\ viewed \in [Windows -> 0..version]
  /\ ledger \in [Keys -> Requests \cup {{}}]
  /\ held \in [Keys -> SUBSET {1, 2}]
  /\ grants \in Nat
LocalPolicy == policyWriter # "paired_p2p"
NoDuplicate ==
  /\ grants = Cardinality(Committed)
  /\ held[1] \cap held[2] = {}
  /\ \A k \in Keys : held[k] \subseteq Targets(ledger[k])
ValidBatch == \A k \in Committed : Compatible(ledger[k])
Admission == [][grants' > grants => Cardinality(Occupied') <= limit]_vars
FreshPolicy ==
  [][\A w \in Windows : viewed[w] # 0 /\ viewed'[w] = 0 => viewed[w] = version]_vars
AtomicBatch ==
  [][\A k \in Keys : ledger'[k] # ledger[k] =>
       ledger[k] = {} /\ held'[k] = Targets(ledger'[k])]_vars

ReachTwo == grants < 2
ReachShrink == Cardinality(Occupied) <= limit
ReachBatch == ~(\E k \in Keys : held[k] = {1, 2})
=============================================================================
