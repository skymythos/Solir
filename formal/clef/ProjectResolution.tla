------------------------ MODULE ProjectResolution -----------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLES history, run, busy, seen, request
vars == <<history, run, busy, seen, request>>
Windows == {1, 2}
Runs == {1, 2}
Versions == 0..3
Record == [run : Runs, resolved : BOOLEAN]
Ticket == [run : 0..2, expected : Versions, resolved : BOOLEAN]
Empty == [run |-> 0, expected |-> 0, resolved |-> FALSE]
Version == Len(history)
Closed(v) ==
  IF v = 0 \/ v > Version THEN FALSE
  ELSE history[v].resolved /\ (history[v].run = run \/ Fault = "carry")
Fresh(w) == request[w].expected = Version /\ request[w].run = run
Admit(w) ==
  /\ ~busy \/ Fault = "hide"
  /\ request[w].expected = Version \/ Fault = "lost"
  /\ request[w].run = run \/ Fault = "rebind"

Init ==
  /\ history = <<>> /\ run = 1 /\ busy = FALSE
  /\ seen = [w \in Windows |-> 0] /\ request = [w \in Windows |-> Empty]
Choose(w) ==
  /\ ~busy /\ request[w] = Empty /\ Version < 3
  /\ request' = [request EXCEPT ![w] =
       [run |-> run, expected |-> seen[w], resolved |-> ~Closed(seen[w])]]
  /\ UNCHANGED <<history, run, busy, seen>>
Commit(w, stored) ==
  /\ request[w] # Empty /\ Version < 3
  /\ LET accept == Admit(w) /\ (stored \/ Fault = "storage") IN
       history' = IF accept THEN Append(history, [run |-> run, resolved |-> request[w].resolved])
                  ELSE history
  /\ request' = [request EXCEPT ![w] = Empty]
  /\ UNCHANGED <<run, busy, seen>>
Receive(w, v) ==
  /\ v \in Versions /\ v <= Version
  /\ seen' = [seen EXCEPT ![w] = IF v > @ \/ Fault = "rollback" THEN v ELSE @]
  /\ UNCHANGED <<history, run, busy, request>>
Restart ==
  /\ seen' = [w \in Windows |-> IF Fault = "forget" THEN 0 ELSE Version]
  /\ request' = [w \in Windows |-> Empty]
  /\ UNCHANGED <<history, run, busy>>
Reuse ==
  /\ run = 1 /\ run' = 2 /\ busy' = TRUE
  /\ UNCHANGED <<history, seen, request>>
Activity ==
  /\ busy' = ~busy /\ UNCHANGED <<run, history, seen, request>>
Next ==
  \/ \E w \in Windows : Choose(w) \/ (\E ok \in BOOLEAN : Commit(w, ok))
                         \/ (\E v \in Versions : Receive(w, v))
  \/ Reuse \/ Restart \/ Activity
Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ run \in Runs /\ busy \in BOOLEAN /\ seen \in [Windows -> 0..Version]
  /\ request \in [Windows -> Ticket] /\ Version \in Versions /\ history \in Seq(Record)
Scoped == \A w \in Windows : Closed(seen[w]) => history[seen[w]].run = run
Guarded == [][\A w \in Windows : (Commit(w, TRUE) /\ Version' > Version) =>
   (~busy /\ Fresh(w) /\ history'[Version'] = [run |-> run, resolved |-> request[w].resolved]) ]_vars
Durable == [][\A w \in Windows : Commit(w, FALSE) => UNCHANGED history]_vars
Monotone == [][\A w \in Windows : seen'[w] >= seen[w]]_vars
Recovery == [][Restart => (\A w \in Windows : seen'[w] = Version)]_vars
ReachTwo == ~(request[1] # Empty /\ request[2] # Empty /\ Fresh(1) /\ Fresh(2))
ReachStale == ~(request[1] # Empty /\ ~Fresh(1) /\ Version = 2 /\ seen[2] = 2)
ReachReopen == ~(Version = 2 /\ seen[1] = 1 /\ seen[2] = 2 /\ Closed(1) /\ ~Closed(2))
ReachResume == ~(Version = 1 /\ run = 2 /\ ~busy /\ seen[1] = 1 /\ history[1].run = 1 /\ ~Closed(1))
ReachRestore == ~(Version = 3 /\ seen[1] = 3 /\ seen[2] = 3 /\ Closed(3))
========================================================================
