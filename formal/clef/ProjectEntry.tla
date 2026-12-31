-------------------------- MODULE ProjectEntry -------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLES phase, present, left, result, claims
vars == <<phase, present, left, result, claims>>
Destinations == {"owner", "otherProject", "otherTab"}
Open == {"refresh", "offer"}
Phases == {"create", "closed"} \cup Open
Results == {"ok", "error"}
Init ==
  /\ phase = "create" /\ present = TRUE /\ left = "none"
  /\ result = "none" /\ claims = <<>>
Receive(r) ==
  /\ phase = "create" /\ result' = r
  /\ phase' = IF (r = "ok" \/ Fault = "failed") /\ present
                  /\ (left = "none" \/ Fault = "late") THEN "refresh" ELSE "closed"
  /\ UNCHANGED <<present, left, claims>>
Leave ==
  /\ present /\ present' = FALSE
  /\ left' = IF left = "none" THEN phase ELSE left
  /\ phase' = IF phase \in Open /\ Fault # phase THEN "closed" ELSE phase
  /\ UNCHANGED <<result, claims>>
Return ==
  /\ ~present /\ present' = TRUE
  /\ UNCHANGED <<phase, left, result, claims>>
Show ==
  /\ present /\ phase = "refresh" /\ phase' = "offer"
  /\ UNCHANGED <<present, left, result, claims>>
Claim(d) ==
  /\ present /\ phase = "offer" /\ Len(claims) < 2
  /\ (d = "owner" \/ Fault = d)
  /\ claims' = Append(claims, d)
  /\ phase' = IF Fault = "replay" THEN phase ELSE "closed"
  /\ UNCHANGED <<present, left, result>>
Next ==
  \/ \E r \in Results : Receive(r)
  \/ Leave \/ Return \/ Show
  \/ \E d \in Destinations : Claim(d)
Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ phase \in Phases /\ present \in BOOLEAN /\ left \in Phases \cup {"none"}
  /\ result \in Results \cup {"none"} /\ claims \in Seq(Destinations)
Authorized == phase \in Open => result = "ok"
Revoked == left # "none" => phase \notin Open
Scoped == \A i \in 1..Len(claims) : claims[i] = "owner"
Once == Len(claims) <= 1
ReachCreate == ~(present /\ left = "create" /\ result = "ok" /\ phase = "closed")
ReachRefresh == ~(present /\ left = "refresh" /\ phase = "closed" /\ claims = <<>>)
ReachOffer == ~(present /\ left = "offer" /\ phase = "closed" /\ claims = <<>>)
ReachTransfer == ~(claims = <<"owner">> /\ phase = "closed")
ReachFailure == ~(result = "error" /\ left = "none" /\ phase = "closed")
========================================================================
