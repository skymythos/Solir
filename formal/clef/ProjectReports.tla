--------------------------- MODULE ProjectReports ---------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES known, pending, journal, writes, settled, read, gate, visible, deferred, online
reports == <<known, pending, journal, writes, settled, read>>
attention == <<gate, visible, deferred>>
vars == <<reports, attention, online>>
Revisions == {1, 2}

Init ==
  /\ known = {} /\ pending = {} /\ journal = {} /\ writes = 0
  /\ settled = {} /\ read = {}
  /\ gate = "none" /\ visible = FALSE /\ deferred \in BOOLEAN
  /\ online = TRUE

Complete(r) ==
  /\ r \notin known
  /\ known' = known \cup {r}
  /\ pending' = pending \cup {r}
  /\ UNCHANGED <<journal, writes, settled, read, attention, online>>

Ask ==
  /\ gate = "none" /\ gate' = "waiting"
  /\ visible' = (~deferred \/ Fault # "hide")
  /\ UNCHANGED <<reports, deferred, online>>

Resolve ==
  /\ gate = "waiting" /\ visible
  /\ gate' = "resolved" /\ visible' = FALSE
  /\ UNCHANGED <<reports, deferred, online>>

Send ==
  /\ pending' = IF Fault = "forget" THEN {} ELSE pending
  /\ UNCHANGED <<known, journal, writes, settled, read, attention, online>>

Observe(r) ==
  /\ r \in journal \ read /\ read' = read \cup {r}
  /\ UNCHANGED <<known, pending, journal, writes, settled, attention, online>>

Deadline ==
  /\ deferred /\ Fault # "starve"
  /\ deferred' = FALSE
  /\ UNCHANGED <<reports, gate, visible, online>>

Append(r) ==
  /\ ~deferred /\ r \in pending
  /\ r \notin journal \/ Fault = "repeat"
  /\ journal' = journal \cup {r} /\ writes' = writes + 1
  /\ UNCHANGED <<known, pending, settled, read, attention, online>>

Acknowledge(r) ==
  /\ r \in pending /\ (r \in journal \/ Fault = "early")
  /\ pending' = pending \ {r}
  /\ settled' = settled \cup {r}
  /\ UNCHANGED <<known, journal, writes, read, attention, online>>

Commit ==
  /\ online
  /\ Deadline \/ (\E r \in Revisions : Append(r) \/ Acknowledge(r))

Next ==
  \/ Commit
  \/ /\ online
     /\ Ask \/ Resolve \/ Send \/ (\E r \in Revisions : Complete(r) \/ Observe(r))
  \/ /\ online' = ~online
     /\ UNCHANGED <<reports, attention>>

Spec == Init /\ [][Next]_vars /\ WF_vars(Commit)

TypeOK ==
  /\ known \subseteq Revisions /\ journal \subseteq known /\ read \subseteq journal
  /\ writes \in Nat /\ gate \in {"none", "waiting", "resolved"}
  /\ <<visible, deferred, online>> \in BOOLEAN \X BOOLEAN \X BOOLEAN
Retained == known = pending \cup settled /\ pending \cap settled = {}
ApprovalVisible == gate = "waiting" => visible
OneNotice == writes = Cardinality(journal)
Recorded == settled \subseteq journal
EventuallyRecorded ==
  (<>[]online) => (\A r \in Revisions : (r \in pending) ~> (r \in settled))

ReachDeferred == ~(deferred /\ gate = "waiting" /\ visible /\ pending # {})
ReachBoth == ~(journal = Revisions /\ read = Revisions /\ settled = Revisions)
=============================================================================
