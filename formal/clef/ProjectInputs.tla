-------------------------- MODULE ProjectInputs -------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES rev, phase, base, reader, visible, current, source
vars == <<rev, phase, base, reader, visible, current, source>>
Windows == {2, 3}
Versions == 0..3
Phases == {"new", "empty", "part", "full", "sent", "cancel", "saved", "conflict"}
Staging == {"empty", "part", "full"}
Init ==
  /\ rev = 1 /\ phase = [i \in Windows |-> "new"] /\ base = [i \in Windows |-> 0]
  /\ reader = 0 /\ visible = 0 /\ current = TRUE /\ source = 1
Open(i) ==
  /\ phase[i] = "new"
  /\ phase' = [phase EXCEPT ![i] = "empty"] /\ base' = [base EXCEPT ![i] = rev]
  /\ UNCHANGED <<rev, reader, visible, current, source>>
Append(i) ==
  /\ phase[i] \in {"empty", "part"}
  /\ phase' = [phase EXCEPT ![i] = IF @ = "empty" THEN "part" ELSE "full"]
  /\ rev' = IF Fault = "expose" THEN i ELSE rev
  /\ UNCHANGED <<base, reader, visible, current, source>>
Cancel(i) ==
  /\ phase[i] \in Staging
  /\ phase' = [phase EXCEPT ![i] = "cancel"]
  /\ rev' = IF Fault = "erase" THEN 0 ELSE rev
  /\ UNCHANGED <<base, reader, visible, current, source>>
Send(i) ==
  /\ phase[i] = "full" \/ (Fault = "short" /\ phase[i] = "part")
     \/ (Fault = "replay" /\ phase[i] = "cancel")
  /\ phase' = [phase EXCEPT ![i] = "sent"]
  /\ UNCHANGED <<rev, base, reader, visible, current, source>>
Publish(i) ==
  /\ phase[i] = "sent"
  /\ LET ok == base[i] = rev \/ Fault = "clobber" IN
       /\ phase' = [phase EXCEPT ![i] = IF ok THEN "saved" ELSE "conflict"]
       /\ rev' = IF ok THEN i ELSE rev
       /\ source' = IF ok /\ Fault = "origin" THEN i ELSE source
  /\ UNCHANGED <<base, reader, visible, current>>
AgentWrite ==
  /\ rev' = IF Fault = "worker" THEN 0 ELSE rev
  /\ UNCHANGED <<phase, base, reader, visible, current, source>>
Select ==
  /\ current /\ rev # 0 /\ reader = 0 /\ reader' = rev
  /\ visible' = 0 /\ UNCHANGED <<rev, phase, base, current, source>>
Leave ==
  /\ current /\ current' = FALSE /\ visible' = 0
  /\ UNCHANGED <<rev, phase, base, reader, source>>
Read ==
  /\ reader # 0 /\ reader' = 0
  /\ visible' = IF (current \/ Fault = "cross") /\ (rev = reader \/ Fault = "stale")
                THEN reader ELSE 0
  /\ UNCHANGED <<rev, phase, base, current, source>>
Remove ==
  /\ current /\ visible # 0 /\ visible' = 0
  /\ rev' = IF rev = visible \/ Fault = "delete" THEN 0 ELSE rev
  /\ UNCHANGED <<phase, base, reader, current, source>>
Next ==
  \/ \E i \in Windows : Open(i) \/ Append(i) \/ Cancel(i) \/ Send(i) \/ Publish(i)
  \/ AgentWrite \/ Select \/ Leave \/ Read \/ Remove
Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ rev \in Versions /\ phase \in [Windows -> Phases] /\ base \in [Windows -> Versions]
  /\ reader \in Versions /\ visible \in Versions /\ current \in BOOLEAN /\ source \in Versions
Original == source = 1
Atomic == rev \in Windows => phase[rev] = "saved"
Scoped == ~current => visible = 0
Complete == [][\A i \in Windows : Send(i) => phase[i] = "full"]_vars
Abandon == [][\A i \in Windows : Cancel(i) => UNCHANGED rev]_vars
Compare == [][\A i \in Windows : Publish(i) =>
  IF base[i] = rev THEN rev' = i /\ phase'[i] = "saved"
  ELSE rev' = rev /\ phase'[i] = "conflict"]_vars
ReadOnly == [][AgentWrite => UNCHANGED rev]_vars
Exact == [][(Read /\ reader # rev) => visible' = 0]_vars
SafeRemove == [][(Remove /\ visible # rev) => rev' = rev]_vars
ReachRace == ~(phase[2] = "saved" /\ phase[3] = "conflict" /\ base[2] = base[3])
ReachReplace == ~(rev = 3 /\ base[3] = 2 /\ visible = 3)
ReachCancel == ~(phase[2] = "cancel" /\ phase[3] = "saved" /\ rev = 3)
ReachLate == ~(~current /\ reader = 1 /\ rev = 2)
ReachRemove == ~(phase[2] = "saved" /\ base[2] = 0 /\ rev = 0)
ReachStale == ~(visible = 1 /\ rev = 2)
========================================================================
