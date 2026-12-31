-------------------------- MODULE ProjectRecovery --------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES phase, accepted, current, readable, dispatched, receipt, source, activity, held, restarted
intent == <<accepted, current, readable>>
journal == <<dispatched, receipt>>
projection == <<source, activity>>
vars == <<phase, intent, journal, projection, held, restarted>>

Init ==
  /\ phase = "reserved" /\ accepted = FALSE /\ current = TRUE /\ readable = TRUE
  /\ dispatched = 0 /\ receipt = 0 /\ source = 0 /\ activity = 0
  /\ held = FALSE /\ restarted = FALSE

Accept ==
  /\ phase = "reserved" /\ ~accepted
  /\ accepted' = TRUE
  /\ UNCHANGED <<phase, current, readable, journal, projection, held, restarted>>

Launch ==
  /\ accepted /\ current /\ readable
  /\ phase = "reserved" \/ (phase = "delivered" /\ dispatched = 1)
  /\ phase' = "working" /\ dispatched' = dispatched + 1
  /\ UNCHANGED <<intent, receipt, projection, held, restarted>>

Receive ==
  /\ phase = "working" /\ receipt < dispatched
  /\ receipt' = dispatched
  /\ UNCHANGED <<phase, intent, dispatched, projection, held, restarted>>

Install(n) ==
  /\ activity' = n
  /\ source' = IF Fault = "split" /\ n = 2 THEN source ELSE n

Publish ==
  /\ phase = "working" /\ receipt = dispatched /\ readable
  /\ phase' = "delivered" /\ Install(receipt)
  /\ UNCHANGED <<intent, journal, held, restarted>>

Change ==
  /\ current /\ current' = FALSE
  /\ UNCHANGED <<phase, accepted, readable, journal, projection, held, restarted>>

LoseAccess ==
  /\ readable /\ readable' = FALSE
  /\ UNCHANGED <<phase, accepted, current, journal, projection, held, restarted>>

Unaccepted == ~accepted /\ current /\ readable /\ dispatched = 0
CanReoffer ==
  /\ phase = "reserved" /\ dispatched = 0 /\ Fault # "consume"
  /\ ~accepted \/ Fault = "accepted"
  /\ current \/ Fault = "changed"
  /\ readable \/ Fault = "blind"

Recover ==
  /\ restarted' = TRUE
  /\ phase' = IF CanReoffer THEN "offer" ELSE "inspect"
  /\ held' = (Fault # "drop" /\ phase = "working" /\ (receipt < dispatched \/ ~readable))
  /\ Install(IF Fault = "assume" THEN dispatched ELSE IF readable THEN receipt ELSE activity)
  /\ UNCHANGED <<intent, journal>>

Resolve ==
  /\ phase = "inspect"
  /\ phase' = "resolved" /\ held' = FALSE
  /\ UNCHANGED <<intent, journal, projection, restarted>>

Next ==
  \/ /\ ~restarted
     /\ Accept \/ Launch \/ Receive \/ Publish \/ Change \/ LoseAccess \/ Recover
  \/ Resolve
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ phase \in {"reserved", "working", "delivered", "offer", "inspect", "resolved"}
  /\ intent \in BOOLEAN \X BOOLEAN \X BOOLEAN
  /\ <<held, restarted>> \in BOOLEAN \X BOOLEAN
  /\ dispatched \in 0..2 /\ receipt \in 0..dispatched /\ source \in 0..2 /\ activity \in 0..2
Reoffer == phase = "offer" => Unaccepted
MustRecover == (restarted /\ Unaccepted) => phase = "offer"
Held == (phase = "inspect" /\ dispatched > receipt) => held
Coherent == source = activity
Receipt == activity <= receipt
NoResend == [][restarted => dispatched' = dispatched]_vars
ReachOffer == phase # "offer"
ReachHold == ~(phase = "inspect" /\ held /\ dispatched = 2 /\ activity = 1)
ReachRepair == ~(phase = "inspect" /\ dispatched = 2 /\ activity = 2 /\ ~held)
=============================================================================
