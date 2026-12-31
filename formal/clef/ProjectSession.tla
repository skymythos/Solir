--------------------------- MODULE ProjectSession ---------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES generation, viewed, answered, reserved, running, completed, stop
decision == <<generation, viewed, answered>>
session == <<reserved, running, completed, stop>>
vars == <<decision, session>>

Windows == {1, 2}
Sources == {"goal", "project", "followup"}
Owner == reserved \cup running

Init ==
  /\ generation = 1
  /\ viewed = [w \in Windows |-> 0]
  /\ answered = {}
  /\ reserved = {} /\ running = {} /\ completed = {} /\ stop = FALSE

Open(w) ==
  /\ answered = {} /\ viewed[w] # generation
  /\ viewed' = [viewed EXCEPT ![w] = generation]
  /\ UNCHANGED <<generation, answered, session>>

Replace ==
  /\ answered = {} /\ generation = 1
  /\ generation' = 2
  /\ UNCHANGED <<viewed, answered, session>>

Answer(w) ==
  /\ viewed[w] # 0
  /\ viewed[w] = generation \/ Fault = "outdated"
  /\ answered = {} \/ answered = {w} \/ Fault = "split"
  /\ answered' = answered \cup {w}
  /\ UNCHANGED <<generation, viewed, session>>

Acquire(source) ==
  /\ ~stop
  /\ Owner = {} \/ Fault = "parallel"
  /\ source \notin completed
  /\ source # "project" \/ answered = {1}
  /\ reserved' = reserved \cup {source}
  /\ UNCHANGED <<decision, running, completed, stop>>

Launch(source) ==
  /\ source \in reserved
  /\ ~stop \/ Fault = "cancel"
  /\ reserved' = reserved \ {source}
  /\ running' = running \cup {source}
  /\ UNCHANGED <<decision, completed, stop>>

Cancel ==
  /\ ~stop /\ stop' = TRUE
  /\ reserved' = IF Fault = "cancel" THEN reserved ELSE {}
  /\ UNCHANGED <<decision, running, completed>>

Finish(source) ==
  /\ source \in running /\ running' = running \ {source}
  /\ completed' = completed \cup {source}
  /\ UNCHANGED <<decision, reserved, stop>>

Next ==
  \/ \E w \in Windows : Open(w) \/ Answer(w)
  \/ Replace \/ Cancel
  \/ \E s \in Sources : Acquire(s) \/ Launch(s) \/ Finish(s)
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ generation \in 1..2 /\ viewed \in [Windows -> 0..generation]
  /\ answered \subseteq Windows /\ stop \in BOOLEAN
  /\ Owner \subseteq Sources /\ completed \subseteq Sources
SingleWinner == Cardinality(answered) <= 1
CurrentAnswer == \A w \in answered : viewed[w] = generation
Exclusive ==
  /\ Cardinality(Owner) <= 1
  /\ reserved \cap running = {}
  /\ Owner \cap completed = {}
  /\ "project" \in Owner => answered = {1}
StableReceipt == [][answered # {} => UNCHANGED decision]_vars
CancelFirst == [][stop => running' \subseteq running]_vars

ReachRivals == ~(answered = {1} /\ viewed[2] = generation /\ completed = Sources)
ReachStop == ~(stop /\ running # {})
=============================================================================
