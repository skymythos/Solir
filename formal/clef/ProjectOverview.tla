------------------------- MODULE ProjectOverview ------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES run, work, binding, ticket, evidence, age, mark, sibling
vars == <<run, work, binding, ticket, evidence, age, mark, sibling>>
Activities == {"working", "waiting", "failed", "done"}
Remote == {"unknown", "draft", "open", "approved", "auto", "queue", "merged"}
Runs == 1..2
Nothing == [run |-> 0, binding |-> 0]
Current == [run |-> run, binding |-> binding]
Empty == [scope |-> Nothing, remote |-> "unknown"]
NoMark == [run |-> 0, closed |-> FALSE]
Queued == {"auto", "queue"}
Bound == binding # 0
Live == Bound /\ evidence.scope = Current
Phase == IF Live THEN evidence.remote ELSE "unknown"
Reopened == mark.run = run /\ ~mark.closed
Closed == mark.run = run /\ mark.closed
AllMerged == Phase = "merged" /\ (sibling \/ Fault = "partial")
Landing == (Phase \in Queued \/ (Fault = "approved" /\ Phase = "approved")) /\ sibling
Resolved == Closed \/ age >= (IF Fault = "early" THEN 6 ELSE 7)
            \/ (AllMerged /\ (~Reopened \/ Fault = "forget"))
Group ==
  IF work # "done" /\ Fault # "mask" THEN
    IF work = "working" THEN "working" ELSE "waiting"
  ELSE IF Resolved THEN "resolved"
  ELSE IF Phase = "open" \/ (Phase = "draft" /\ Fault = "draft") THEN "review"
  ELSE IF Landing THEN "landing"
  ELSE "idle"

Init ==
  /\ run = 1 /\ work = "working" /\ binding = 1 /\ ticket = Nothing
  /\ evidence = Empty /\ age = 0 /\ mark = NoMark /\ sibling \in BOOLEAN

Watch ==
  /\ Bound /\ ticket = Nothing /\ ticket' = Current
  /\ UNCHANGED <<run, work, binding, evidence, age, mark, sibling>>
Deliver ==
  /\ ticket # Nothing /\ ticket' = Nothing
  /\ \E p \in Remote :
       evidence' = IF ticket = Current \/ Fault = "late"
                   THEN [scope |-> Current, remote |-> p] ELSE evidence
  /\ age' = IF Fault = "touch" THEN 0 ELSE age
  /\ UNCHANGED <<run, work, binding, mark, sibling>>
Detach ==
  /\ binding = 1 /\ binding' = 0 /\ evidence' = Empty /\ age' = 0
  /\ UNCHANGED <<run, work, ticket, mark, sibling>>
Rebind ==
  /\ binding = 0 /\ binding' = 2 /\ age' = 0
  /\ UNCHANGED <<run, work, ticket, evidence, mark, sibling>>
Advance ==
  /\ work \in {"working", "waiting"}
  /\ work' \in Activities \ {work} /\ age' = 0
  /\ UNCHANGED <<run, binding, ticket, evidence, mark, sibling>>
Reuse ==
  /\ run = 1 /\ work \in {"done", "failed"}
  /\ run' = 2 /\ work' = "working" /\ age' = 0
  /\ evidence' = IF Fault = "reuse" THEN [evidence EXCEPT !.scope = [run |-> 2, binding |-> binding]] ELSE evidence
  /\ UNCHANGED <<binding, ticket, mark, sibling>>
SetResolution ==
  /\ work = "done"
  /\ mark' = [run |-> run, closed |-> ~Resolved]
  /\ age' = IF Resolved THEN 0 ELSE age
  /\ UNCHANGED <<run, work, binding, ticket, evidence, sibling>>
Tick ==
  /\ age' = IF work = "done" /\ age < 7 THEN age + 1 ELSE age
  /\ UNCHANGED <<run, work, binding, ticket, evidence, mark, sibling>>
Next == Watch \/ Deliver \/ Detach \/ Rebind \/ Advance \/ Reuse \/ SetResolution \/ Tick
Spec == Init /\ [][Next]_vars

Scope == [run : 0..2, binding : 0..2]
TypeOK ==
  /\ run \in Runs /\ work \in Activities /\ binding \in 0..2 /\ ticket \in Scope
  /\ evidence \in [scope : Scope, remote : Remote] /\ age \in 0..7
  /\ mark \in [run : 0..2, closed : BOOLEAN] /\ sibling \in BOOLEAN
Attention == (work \in {"waiting", "failed"} => Group = "waiting")
             /\ (work = "working" => Group = "working")
Qualified == (Group = "landing" => Live /\ sibling /\ evidence.remote \in Queued)
             /\ (Group = "review" => Live /\ evidence.remote = "open")
Sound == Group = "resolved" => work = "done" /\
         (Closed \/ age >= 7 \/ (Live /\ evidence.remote = "merged" /\ sibling /\ ~Reopened))
Week == (work = "done" /\ age = 7) => Group = "resolved"
Fresh == [][(Deliver /\ ticket # Current) => UNCHANGED evidence]_vars
ReadOnly == [][Deliver => UNCHANGED <<age, run, mark, work>>]_vars
Isolated == [][Reuse => Phase' = "unknown"]_vars
CanReopen == [][(SetResolution /\ Group = "resolved") => Group' # "resolved"]_vars

ReachMerge == ~(Group = "resolved" /\ age = 0 /\ ~Closed /\ Phase = "merged")
ReachReset == ~(Reopened /\ Group = "idle" /\ Phase = "merged" /\ sibling)
ReachQueue == ~(Group = "landing" /\ Phase = "queue")
ReachAuto == ~(Group = "landing" /\ Phase = "auto")
ReachReview == ~(Group = "review" /\ run = 2)
ReachWeek == ~(Group = "resolved" /\ age = 7 /\ Reopened /\ ~Bound)
ReachStale == ~(ticket.run = 1 /\ ticket.binding = 1 /\ binding = 2 /\ run = 2)
========================================================================
