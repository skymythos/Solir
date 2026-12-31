-------------------------- MODULE ProjectDecision --------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES policy, source, snapshot, phase, drift, reply, result, late
vars == <<policy, source, snapshot, phase, drift, reply, result, late>>
Modes == {"off", "shadow", "active"}
Initial == [mode |-> "off", rev |-> 0, local |-> TRUE, expected |-> 0]
Policies == [mode : Modes, rev : 0..2, local : BOOLEAN, expected : 0..1]
Sources == {"automatic", "manual", "standalone"}
Changes == {"parent", "manual", "child", "busy", "version", "scope", "revoked", "credential"}
Replies == {"eligible", "foreign", "unknown", "abstain", "widen"}
Working == phase \in {"pending", "answered"}
Init ==
  /\ policy = Initial /\ snapshot = Initial /\ source \in Sources
  /\ phase = "ready" /\ drift = "none" /\ reply = "none"
  /\ result = "none" /\ late = FALSE

Save ==
  /\ phase # "closed" /\ policy.rev < 2
  /\ \E mode \in Modes, local \in BOOLEAN, expected \in 0..policy.rev :
       /\ local \/ Fault = "peer"
       /\ expected = policy.rev \/ Fault = "conflict"
       /\ policy' = [mode |-> mode, rev |-> policy.rev + 1, local |-> local, expected |-> expected]
  /\ UNCHANGED <<source, snapshot, phase, drift, reply, result, late>>

Begin ==
  /\ phase = "ready"
  /\ snapshot' = policy
  /\ phase' = IF (source = "automatic" \/ Fault = "manual") /\
                 (policy.mode # "off" \/ Fault = "disabled")
              THEN "pending" ELSE "closed"
  /\ result' = IF phase' = "closed" \/ policy.mode = "shadow" THEN "base" ELSE "none"
  /\ UNCHANGED <<policy, source, drift, reply, late>>

Invalidate ==
  /\ Working /\ drift = "none" /\ drift' \in Changes
  /\ UNCHANGED <<policy, source, snapshot, phase, reply, result, late>>

Answer ==
  /\ phase = "pending" /\ phase' = "answered" /\ reply' \in Replies
  /\ UNCHANGED <<policy, source, snapshot, drift, result, late>>

Admit ==
  /\ snapshot.mode = "active" \/ Fault = "steer"
  /\ policy.rev = snapshot.rev \/ Fault = "revision"
  /\ drift = "none" \/ Fault = drift
  /\ reply = "eligible" \/ Fault = reply

Finish ==
  /\ phase = "answered" /\ phase' = "closed"
  /\ result' = IF Admit THEN IF reply = "widen" THEN "widened" ELSE "selected"
                ELSE "base"
  /\ UNCHANGED <<policy, source, snapshot, drift, reply, late>>

Stop(reason) ==
  /\ Working /\ phase' = "closed"
  /\ result' = IF result = "base" \/ reason = "timeout" THEN "base" ELSE "cancelled"
  /\ UNCHANGED <<policy, source, snapshot, drift, reply, late>>

Redeliver ==
  /\ phase = "closed" /\ ~late /\ late' = TRUE
  /\ result' = IF Fault = "replay" /\ result = "cancelled" THEN "selected" ELSE result
  /\ UNCHANGED <<policy, source, snapshot, phase, drift, reply>>

Timeout == phase = "pending" /\ Fault # "stall" /\ Stop("timeout")
Next ==
  \/ Save \/ Begin \/ Invalidate \/ Answer \/ Finish \/ Timeout
  \/ Stop("cancel") \/ Stop("restart") \/ Redeliver
  \/ phase = "closed" /\ UNCHANGED vars
Spec == Init /\ [][Next]_vars /\ WF_vars(Timeout) /\ WF_vars(Finish)

TypeOK ==
  /\ policy \in Policies /\ snapshot \in Policies /\ source \in Sources
  /\ phase \in {"ready", "pending", "answered", "closed"}
  /\ drift \in Changes \cup {"none"} /\ reply \in Replies \cup {"none"}
  /\ result \in {"none", "base", "selected", "cancelled", "widened"} /\ late \in BOOLEAN
LocalSave == policy.rev > 0 => policy.local /\ policy.expected + 1 = policy.rev
OptIn == Working => snapshot.mode # "off" /\ source = "automatic"
Independent == phase # "ready" /\ snapshot.mode = "shadow" => result = "base"
Eligible ==
  result = "selected" =>
    /\ source = "automatic" /\ snapshot.mode = "active" /\ policy = snapshot
    /\ drift = "none" /\ reply = "eligible"
Authority == result # "widened"
Final == [][phase = "closed" => UNCHANGED result]_vars
Settles == Working ~> phase = "closed"
ReachShadow == ~(phase = "closed" /\ snapshot.mode = "shadow" /\ reply = "eligible" /\ result = "base")
ReachSelection == ~(result = "selected")
ReachConflict == ~(phase = "closed" /\ policy.rev > snapshot.rev /\ reply = "eligible" /\ result = "base")
ReachBusy == ~(drift = "busy" /\ result = "base" /\ reply = "eligible" /\ snapshot.mode = "active")
ReachCancelled == ~(result = "cancelled" /\ late)
ReachManual == ~(source = "manual" /\ snapshot.mode = "active" /\ result = "base")
=============================================================================
