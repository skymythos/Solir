------------------------- MODULE ProjectRouting ----------------------------
CONSTANT Fault
VARIABLES approved, reserved, reported, receipts, patches, completed, result, sources, notes
inputs == <<approved, reserved, reported, receipts, patches>>
outputs == <<result, sources, notes>>
vars == <<inputs, completed, outputs>>
Threads == {"first", "second"}
Readers == Threads \ reserved

Init ==
  /\ approved \in BOOLEAN
  /\ reserved \in SUBSET Threads /\ reported \in SUBSET Threads
  /\ receipts \in SUBSET Threads /\ patches \in SUBSET Threads
  /\ completed = {} /\ result = "waiting" /\ sources = {} /\ notes = {}

Complete(i) ==
  /\ i \notin completed
  /\ (i \in reserved <=> i \in reported) \/ Fault = "switch"
  /\ completed' = completed \cup {i}
  /\ UNCHANGED <<inputs, outputs>>

Ready == completed = Threads /\ result = "waiting"
Editors == IF approved THEN reserved ELSE reported
Required == IF ~approved /\ Fault = "direct" THEN Threads ELSE Editors
Review ==
  /\ Ready
  /\ Editors # {} \/ Fault = "empty"
  /\ receipts = Threads \/ Fault = "missing"
  /\ Required \subseteq patches \/ Fault = "unpatched"
  /\ patches \subseteq Editors \/ Fault = "dirty"
  /\ result' = "review"
  /\ sources' = IF Fault = "promote" THEN Threads ELSE Editors
  /\ notes' = IF Fault = "omit" THEN {} ELSE Threads \ Editors
  /\ UNCHANGED <<inputs, completed>>

Report ==
  /\ Ready /\ Editors = {}
  /\ result' = "report" /\ notes' = Threads
  /\ UNCHANGED <<inputs, completed, sources>>

Next == (\E i \in Threads : Complete(i)) \/ Review \/ Report \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ approved \in BOOLEAN
  /\ \A v \in {reserved, reported, receipts, patches, completed, sources, notes} : v \subseteq Threads
  /\ result \in {"waiting", "report", "review"}
BoundRoles == completed \cap reported = completed \cap reserved
OnlyEdits == result = "review" => sources = reserved /\ sources # {}
Evidence == result = "review" => receipts = Threads /\ patches = reserved
KeepReaders == result # "waiting" => notes = Readers /\ notes \cap sources = {}
MixedReady ==
  Ready /\ Readers # {} /\ reserved # {} /\ receipts = Threads /\ patches = reserved
    => ENABLED Review
ResearchOnly == Ready /\ reserved = {} => ENABLED Report

ReachDirect == ~(result = "review" /\ ~approved /\ notes # {} /\ sources # {})
ReachCard == ~(result = "review" /\ approved /\ notes # {} /\ sources # {})
ReachResearch == ~(result = "report" /\ notes = Threads /\ sources = {})
ReachMissing == ~(Ready /\ receipts # Threads /\ patches = reserved /\ reserved # {} /\ ~ENABLED Review)
=============================================================================

