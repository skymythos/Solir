--------------------------- MODULE ProjectReply ---------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES edit, held, done, answer, open, count, staged
vars == <<edit, held, done, answer, open, count, staged>>
Original == 1
Latest == 2

Init ==
  /\ edit \in BOOLEAN /\ held \in BOOLEAN
  /\ done = FALSE /\ answer = Original /\ open = TRUE
  /\ count = 0 /\ staged = 0

Receive ==
  /\ answer = Original /\ answer' = Latest
  /\ UNCHANGED <<edit, held, done, open, count, staged>>

Complete ==
  /\ ~done /\ done' = TRUE
  /\ UNCHANGED <<edit, held, answer, open, count, staged>>

Close ==
  /\ open /\ open' = FALSE
  /\ UNCHANGED <<edit, held, done, answer, count, staged>>

Returnable ==
  /\ done /\ ~held
  /\ ~edit \/ Fault = "edit"
  /\ Fault # "blocked"
Stage ==
  /\ open \/ Fault = "closed"
  /\ Returnable
  /\ answer = Latest \/ Fault = "previous"
  /\ count = 0 \/ (Fault = "again" /\ count = 1)
  /\ staged' = answer /\ count' = count + 1
  /\ UNCHANGED <<edit, held, done, answer, open>>

Next == Receive \/ Complete \/ Close \/ Stage \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ edit \in BOOLEAN /\ held \in BOOLEAN /\ done \in BOOLEAN /\ open \in BOOLEAN
  /\ answer \in {Original, Latest} /\ count \in 0..2 /\ staged \in 0..Latest
CurrentOnly == count > 0 => staged = Latest /\ done /\ ~held /\ ~edit
OfferReply == open /\ done /\ ~held /\ ~edit /\ answer = Latest /\ count = 0 => ENABLED Stage
AppendOnce == count <= 1
OpenView == [][count' > count => open]_vars

ReachDraft == ~(done /\ answer = Original /\ ~held /\ ~edit /\ open /\ count = 0)
ReachReturn == ~(staged = Latest /\ count = 1)
ReachHold == ~(edit /\ done /\ answer = Latest /\ ~held /\ ~Returnable)
=============================================================================
