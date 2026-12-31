------------------------- MODULE ProjectJourney -------------------------
EXTENDS Naturals, FiniteSets, Sequences
CONSTANT Fault
VARIABLES jobs, memory, panel, drafts, marker
vars == <<jobs, memory, panel, drafts, marker>>
Workers == {"docs", "api"}
Panels == Workers \cup {"main", "overview", "context", "closed"}
Modes == {"auto", "full"}
Running == {"running", "ready", "executing"}
Waiting == {"pending", "allow", "deny"}
Terminal == {"done", "rejected", "stopped"}
Other(t) == IF t = "docs" THEN "api" ELSE "docs"
Limit(t) == IF t = "docs" THEN 2 ELSE 1
Key(t) == <<"project", "main", t>>
Turn(t) == Len(jobs[t].links)
Ticket(t, n) ==
  [owner |-> Key(t), run |-> n, approval |-> <<t, n>>, command |-> "check", verified |-> TRUE]
Context(t) == [project |-> "project", history |-> Key(t), revision |-> memory]
Job(t, links, mode, step) ==
  [links |-> links, mode |-> mode, step |-> step, context |-> Context(t),
   receipt |-> {}, calls |-> 0]

Init ==
  /\ memory = 0
  /\ jobs = [t \in Workers |-> Job(t, <<>>, "auto", "new")]
  /\ panel = "overview" /\ drafts = {"main"} /\ marker = 0

Write(t, job) ==
  /\ jobs' = [jobs EXCEPT ![t] = job]
  /\ UNCHANGED <<memory, panel, drafts, marker>>
Move(t, step) == Write(t, [jobs[t] EXCEPT !.step = step])

Start(t) ==
  /\ Turn(t) < Limit(t) /\ jobs[t].step \in {"new", "done"}
  /\ \E mode \in (IF t = "api" THEN {"auto"} ELSE Modes) :
       LET key == IF Fault = "rekey" /\ Turn(t) > 0 THEN Key(Other(t)) ELSE Key(t)
           job == Job(t, Append(jobs[t].links, key), mode, "running")
       IN Write(t, CASE Fault = "mix" -> [job EXCEPT !.context.history = Key(Other(t))]
                     [] Fault = "foreign" -> [job EXCEPT !.context.project = "other"]
                     [] Fault = "oldContext" -> [job EXCEPT !.context.revision = 0]
                     [] OTHER -> job)

Save(editor) ==
  /\ memory = 0 \/ (Fault = "overwrite" /\ editor # memory)
  /\ memory' = editor
  /\ UNCHANGED <<jobs, panel, drafts, marker>>

Navigate(target) ==
  /\ target # panel /\ (target \in Workers => Turn(target) > 0)
  /\ panel' = target
  /\ jobs' = IF Fault = "cancel" /\ target = "closed" /\ jobs["docs"].step = "running"
             THEN [jobs EXCEPT !["docs"].step = "stopped"] ELSE jobs
  /\ UNCHANGED <<memory, drafts, marker>>

Edit ==
  /\ panel = "docs" /\ panel \notin drafts
  /\ drafts' = IF Fault = "erase" THEN {panel} ELSE drafts \cup {panel}
  /\ UNCHANGED <<jobs, memory, panel, marker>>

Steer ==
  /\ panel = "docs" /\ panel \in drafts /\ jobs[panel].step \in Running \cup Waiting
  /\ drafts' = drafts \ {panel}
  /\ jobs' = IF Fault = "steer" THEN [jobs EXCEPT ![panel].step = "ready"] ELSE jobs
  /\ UNCHANGED <<memory, panel, marker>>

Resolve ==
  /\ panel = "docs" /\ jobs[panel].step = "done"
  /\ marker' = IF marker = Turn(panel) THEN 0 ELSE Turn(panel)
  /\ UNCHANGED <<jobs, memory, panel, drafts>>

Assess(t) ==
  /\ jobs[t].step = "running"
  /\ Move(t, IF jobs[t].mode = "full" /\ Fault # "reprompt" THEN "ready" ELSE "pending")

Choose(t) ==
  /\ jobs[t].step = "pending"
  /\ \/ /\ panel \in {"overview", t}
        /\ \E vote \in {"allow", "deny"} : Move(t, vote)
     \/ /\ panel = "main" /\ Fault = "chat" /\ Move(t, "ready")

Replies(t) ==
  LET q == Ticket(t, Turn(t))
  IN {q, [q EXCEPT !.owner = Key(Other(t))], [q EXCEPT !.approval = <<t, 0>>],
      [q EXCEPT !.command = "changed"], [q EXCEPT !.verified = FALSE]}
     \cup (IF Turn(t) = 2 THEN {Ticket(t, 1)} ELSE {})

Record(t) ==
  /\ jobs[t].step \in {"allow", "deny"} \/ (Fault = "duplicate" /\ jobs[t].step = "rejected")
  /\ \E q \in Replies(t) :
       /\ q.verified \/ Fault = "guest"
       /\ q.owner = Key(t) \/ Fault = "sibling"
       /\ q.run = Turn(t) \/ Fault = "stale"
       /\ q.approval = <<t, Turn(t)>> \/ Fault \in {"replace", "stale"}
       /\ q.command = "check" \/ Fault = "substitute"
       /\ Write(t, [jobs[t] EXCEPT !.receipt = {q},
                    !.step = IF @ = "deny" /\ Fault # "invert" THEN "rejected" ELSE "ready"])

Execute(t) ==
  /\ jobs[t].step = "ready" \/ (Fault = "replay" /\ jobs[t].step = "executing")
  /\ Write(t, [jobs[t] EXCEPT !.step = "executing", !.calls = @ + 1])

Service(t) ==
  \/ Assess(t) \/ Record(t) \/ Execute(t)
  \/ /\ jobs[t].step = "pending" /\ Move(t, "rejected")
  \/ /\ jobs[t].step = "executing" /\ Fault # "stall" /\ Move(t, "done")

Stop(t) ==
  /\ jobs[t].step \in Running \cup Waiting
  /\ jobs' = [i \in Workers |->
       IF i = t \/ (Fault = "cascade" /\ jobs[i].step \in Running \cup Waiting)
       THEN [jobs[i] EXCEPT !.step = "stopped"] ELSE jobs[i]]
  /\ UNCHANGED <<memory, panel, drafts, marker>>
Next ==
  \/ \E t \in Workers : Start(t) \/ Choose(t) \/ Service(t) \/ Stop(t)
  \/ \E target \in Panels : Navigate(target)
  \/ \E editor \in {1, 2} : Save(editor)
  \/ Edit \/ Steer \/ Resolve
Spec == Init /\ [][Next]_vars /\ (\A t \in Workers : WF_vars(Service(t)))

Active == {t \in Workers : Turn(t) > 0}
Rows == UNION {{jobs[t].links[i] : i \in 1..Turn(t)} : t \in Active}
Counted ==
  {t \in Active : (jobs[t].step \in Running \/ (Fault = "wait" /\ jobs[t].step \in Waiting))
                 /\ (Fault # "hidden" \/ panel # "closed")}
Displayed ==
  IF Fault = "history" THEN Cardinality(UNION {{<<t, i>> : i \in 1..Turn(t)} : t \in Counted})
  ELSE Cardinality({Key(t) : t \in Counted})
TypeOK ==
  /\ memory \in 0..2 /\ panel \in Panels /\ drafts \subseteq {"main", "docs"}
  /\ marker \in 0..Turn("docs")
  /\ DOMAIN jobs = Workers
  /\ \A t \in Workers :
       /\ jobs[t].mode \in Modes /\ Turn(t) \in 0..Limit(t)
       /\ jobs[t].step \in Running \cup Waiting \cup Terminal \cup {"new"}
       /\ jobs[t].calls \in Nat /\ jobs[t].context.revision \in 0..2
StableChild ==
  /\ Rows = {Key(t) : t \in Active}
  /\ \A t \in Active : \A i \in 1..Turn(t) : jobs[t].links[i] = Key(t)
RunningCount == Displayed = Cardinality({t \in Workers : jobs[t].step \in Running})
Scoped == \A t \in Active :
  /\ jobs[t].context.project = "project" /\ jobs[t].context.history = Key(t)
  /\ jobs[t].context.revision \in {0, memory}
Authorized == \A t \in Active :
  LET j == jobs[t] IN
  /\ j.receipt = {} \/ j.receipt = {Ticket(t, Turn(t))}
  /\ j.mode = "auto" /\ (j.step = "ready" \/ j.calls > 0) => j.receipt # {}
NoReprompt == \A t \in Active :
  jobs[t].mode = "full" => jobs[t].step \notin Waiting /\ jobs[t].receipt = {}
Once == \A t \in Active : jobs[t].calls <= 1
Resolved == jobs["docs"].step = "done" /\ marker # 0 /\ (marker = Turn("docs") \/ Fault = "oldMark")
CurrentMark == Resolved => marker = Turn("docs")
Independent == [][panel' # panel => UNCHANGED <<jobs, memory, drafts, marker>>]_vars
DraftIsolation == [][drafts' # drafts =>
  panel \in Workers /\ UNCHANGED <<jobs, memory, marker>> /\
  (drafts' = drafts \cup {panel} \/ drafts' = drafts \ {panel})]_vars
NoOverwrite == [][memory # 0 => memory' = memory]_vars
Snapshot == [][\A t \in Workers :
  IF Turn(t)' = Turn(t) THEN jobs'[t].context = jobs[t].context
  ELSE jobs'[t].context = Context(t)]_vars
FinalDecision == [][\A t \in Active :
  jobs[t].step \in Terminal /\ Turn(t)' = Turn(t) => jobs'[t] = jobs[t]]_vars
HonorDenial == [][\A t \in Active :
  jobs[t].step = "deny" => jobs'[t].step \in {"deny", "rejected", "stopped"}]_vars
WorkerIsolation == [][Cardinality({t \in Workers : jobs[t] # jobs'[t]}) <= 1]_vars
Settles == \A t \in Workers : (jobs[t].step \in Running \cup Waiting) ~> (jobs[t].step \in Terminal)

ReachPrimary == ~(panel = "closed" /\ jobs["api"].step = "pending" /\
                  Turn("docs") = 2 /\ Displayed = 1 /\ "docs" \in drafts)
ReachAuto == ~(jobs["docs"].mode = "auto" /\ jobs["docs"].step = "done" /\ Turn("docs") = 2)
ReachFull == ~(jobs["docs"].mode = "full" /\ jobs["docs"].step = "done")
ReachReplace == ~(Turn("docs") = 2 /\ jobs["docs"].step = "allow" /\ panel = "context")
ReachRejected == ~(jobs["api"].step = "rejected" /\ jobs["api"].receipt # {})
ReachReopen == ~(Resolved /\ ENABLED Resolve)
ReachSteer == ~(jobs["api"].step = "pending" /\ Turn("docs") = 2 /\ ENABLED Steer)
ReachStop == ~(jobs["docs"].step = "stopped" /\ jobs["api"].step = "pending")
ReachSave == ~(jobs["api"].context.revision = 0 /\ jobs["docs"].context.revision = 1 /\
               Active = Workers /\ Displayed = 2)
=========================================================================
