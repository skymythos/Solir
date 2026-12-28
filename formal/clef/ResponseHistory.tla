
------------------------- MODULE ResponseHistory -------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS MaxEpoch, MaxReplies
VARIABLES epoch, active, saved, sent, status, receiver, review, phase

vars == <<epoch, active, saved, sent, status, receiver, review, phase>>
Versions == 1..MaxReplies
Available == saved \cup {active}
Ready == status = "idle" /\ receiver = "owner" /\ epoch < MaxEpoch
Current == review.version = epoch /\ review.source = active
Selectable == review.target \in saved
Regen == review.target = 0 /\ Cardinality(Available) < MaxReplies

NoReview == [version |-> 0, source |-> 0, target |-> 0, changed |-> FALSE]

Init == /\ epoch = 1 /\ active = 1 /\ saved = {} /\ sent = {1}
        /\ status = "idle" /\ receiver = "owner" /\ phase = "open"
        /\ review = NoReview

Inspect == /\ phase = "open"
           /\ \E target \in (saved \cup {0}) :
                 review' = [version |-> epoch, source |-> active, target |-> target, changed |-> FALSE]
           /\ UNCHANGED <<epoch, active, saved, sent, status, receiver, phase>>

SelectModel == /\ phase = "open" /\ Current /\ Regen
               /\ review' = [review EXCEPT !.changed = ~@]
               /\ UNCHANGED <<epoch, active, saved, sent, status, receiver, phase>>

Cancel == /\ phase = "open" /\ review # NoReview
          /\ review' = NoReview
          /\ UNCHANGED <<epoch, active, saved, sent, status, receiver, phase>>

Busy == /\ phase = "open"
        /\ status' \in {"idle", "running", "approval", "followup", "goal"}
        /\ UNCHANGED <<epoch, active, saved, sent, receiver, review, phase>>

SwitchReceiver == /\ phase = "open" /\ status = "idle"
                  /\ receiver' \in {"owner", "other"}
                  /\ UNCHANGED <<epoch, active, saved, sent, status, review, phase>>

ChangeHistory == /\ phase = "open" /\ Ready
                 /\ epoch' = epoch + 1
                 /\ UNCHANGED <<active, saved, sent, status, receiver, review, phase>>

Stage == /\ phase = "open" /\ Ready /\ Current /\ (Selectable \/ Regen)
         /\ phase' = "snapshot"
         /\ UNCHANGED <<epoch, active, saved, sent, status, receiver, review>>

Abandon == /\ phase = "snapshot" /\ phase' = "open"
           /\ UNCHANGED <<epoch, active, saved, sent, status, receiver, review>>

Commit == /\ phase = "snapshot"
          /\ phase' = "pending"
          /\ epoch' = epoch + 1
          /\ active' = IF Regen THEN Cardinality(Available) + 1 ELSE review.target
          /\ saved' = Available \ {active'}
          /\ sent' = IF Regen THEN sent \cup {active'} ELSE sent
          /\ status' = IF Regen THEN "running" ELSE "idle"
          /\ UNCHANGED <<receiver, review>>

Recover == /\ phase = "pending" /\ phase' = "open"
           /\ UNCHANGED <<epoch, active, saved, sent, status, receiver, review>>

Next == Inspect \/ SelectModel \/ Cancel \/ Busy \/ SwitchReceiver \/ ChangeHistory \/ Stage \/ Abandon \/ Commit \/ Recover
Spec == Init /\ [][Next]_vars /\ WF_vars(Recover) /\ WF_vars(Commit \/ Abandon)

SingleActive == active \in Versions /\ active \notin saved /\ Available = sent
Bounded == epoch \in 1..MaxEpoch /\ sent \subseteq Versions
Admitted == phase = "snapshot" => Ready /\ Current /\ (Selectable \/ Regen)
Fenced == [][active # active' =>
             Current /\ Ready /\ epoch' = epoch + 1 /\ phase = "snapshot"]_vars
NoSelectionSend == [][active' \in saved =>
                      active' = review.target /\ sent' = sent /\ status' = "idle"]_vars
TentativeOnly == [][review' # review =>
                     UNCHANGED <<active, saved, sent, epoch, receiver>>]_vars
CancelDiscards == [][Cancel => ~Current' /\ ~review'.changed]_vars
SingleRegeneration == [][sent # sent' =>
                         Regen /\ active' \notin sent /\ sent' = sent \cup {active'}]_vars
Reclaim == phase # "open" ~> phase = "open"
=============================================================================
