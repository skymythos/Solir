------------------------- MODULE ProjectPermission -------------------------
CONSTANT Fault
VARIABLES root, preference, operation, live, phase, asked, approved
context == <<root, preference, operation, live>>
vars == <<context, phase, asked, approved>>
Modes == {"auto", "full", "ask"}
Operations == {"command", "dispatch", "unbound", "unverified"}
Direct == \/ root = "full" /\ operation = "command"
          \/ root \in {"auto", "full"} /\ operation = "dispatch"
Selected == IF Fault = "switch" THEN preference ELSE root

Command == Selected = "full" /\ (operation = "command" \/ Fault = "unverified")
Dispatch == /\ Selected \in {"auto", "full"} /\ Fault # "redispatch"
            /\ (operation = "dispatch" \/ (operation = "unbound" /\ Fault = "spoof"))

Init ==
  /\ root \in Modes /\ preference = root
  /\ operation \in Operations /\ live = TRUE
  /\ phase = "start" /\ asked = FALSE /\ approved = FALSE

Change ==
  /\ preference' \in Modes
  /\ UNCHANGED <<root, operation, live, phase, asked, approved>>

Revoke ==
  /\ live /\ live' = FALSE
  /\ UNCHANGED <<root, preference, operation, phase, asked, approved>>

Assess ==
  /\ phase = "start" /\ live
  /\ asked' = ~((Command \/ Dispatch) /\ Fault # "reprompt")
  /\ phase' = IF asked' THEN "waiting" ELSE "ready"
  /\ UNCHANGED <<context, approved>>

Sign ==
  /\ phase = "waiting" /\ phase' = "signed"
  /\ UNCHANGED <<context, asked, approved>>

Record ==
  /\ phase = "signed"
  /\ approved' = (live \/ Fault = "late")
  /\ phase' = IF approved' THEN "ready" ELSE "rejected"
  /\ UNCHANGED <<context, asked>>

Deliver ==
  /\ phase = "ready" /\ Fault # "stall"
  /\ phase' = IF live \/ Fault = "stale" THEN "sent" ELSE "rejected"
  /\ UNCHANGED <<context, asked, approved>>

Next == Change \/ Revoke \/ Assess \/ Sign \/ Record \/ Deliver
Spec == Init /\ [][Next]_vars /\ WF_vars(Record) /\ WF_vars(Deliver)
TypeOK ==
  /\ root \in Modes /\ preference \in Modes /\ operation \in Operations
  /\ live \in BOOLEAN /\ asked \in BOOLEAN /\ approved \in BOOLEAN
  /\ phase \in {"start", "waiting", "signed", "ready", "sent", "rejected"}
Scoped == phase = "sent" => Direct \/ (asked /\ approved)
NoReprompt == Direct => ~asked
FreshRecord == [][~approved /\ approved' => live]_vars
CurrentRun == [][phase # "sent" /\ phase' = "sent" => live]_vars
Settles == phase \in {"signed", "ready"} ~> phase \in {"sent", "rejected"}
ReachAuto == ~(phase = "sent" /\ root = "auto" /\ approved /\ operation = "command")
ReachFull == ~(phase = "sent" /\ root = "full" /\ ~asked /\ preference = "ask" /\ operation = "command")
ReachDispatch == ~(phase = "sent" /\ root = "auto" /\ operation = "dispatch" /\ ~asked)
ReachUnbound == ~(phase = "waiting" /\ root = "full" /\ operation = "unbound")
ReachRevoked == ~(phase = "rejected" /\ asked /\ ~approved)
ReachFinalCheck == ~(phase = "rejected" /\ approved)
=============================================================================
