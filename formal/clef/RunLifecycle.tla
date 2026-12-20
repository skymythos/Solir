-------------------------- MODULE RunLifecycle --------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Runs, Tools
VARIABLES head, state, target, committed, reviewed, sent, finished, stop
vars == <<head,state,target,committed,reviewed,sent,finished,stop>>
Open == state \in {"accepted","running","stopping","unknown"}
Init == /\ head = 0 /\ state = "idle" /\ target = 0 /\ committed = 0
        /\ reviewed = 0 /\ sent = {} /\ finished = {} /\ stop = 0
Prepare == /\ ~Open /\ reviewed' = head + 1
           /\ UNCHANGED <<head,state,target,committed,sent,finished,stop>>
Accept == /\ ~Open /\ head < Runs /\ reviewed = head + 1
          /\ head' = head + 1 /\ target' \in Tools /\ state' = "accepted"
          /\ UNCHANGED <<committed,reviewed,sent,finished,stop>>
Dispatch == /\ state = "accepted" /\ head \notin sent
            /\ state' = "running" /\ sent' = sent \cup {head}
            /\ UNCHANGED <<head,target,committed,reviewed,finished,stop>>
RequestStop == /\ Open /\ stop' = head
               /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished>>
Cancel == /\ state \in {"running","accepted"} /\ stop = head
          /\ state' = "stopping"
          /\ UNCHANGED <<head,target,committed,reviewed,sent,finished,stop>>
Crash == /\ Open /\ state' = "unknown"
         /\ UNCHANGED <<head,target,committed,reviewed,sent,finished,stop>>
Finish(r) == /\ Open /\ r = head /\ r \notin finished
             /\ state' \in IF state = "running" THEN {"done","failed"} ELSE {"failed","stopped"}
             /\ finished' = finished \cup {r}
             /\ committed' = IF state' = "done" THEN target ELSE committed
             /\ UNCHANGED <<head,target,reviewed,sent,stop>>
Resolve == \E r \in 1..Runs : Finish(r)
Next == Prepare \/ Accept \/ Dispatch \/ RequestStop \/ Cancel \/ Crash \/ Resolve
Spec == Init /\ [][Next]_vars /\ WF_vars(Resolve)
OneActive == (1..head) \ finished = IF Open THEN {head} ELSE {}
Reviewed == Open => reviewed = head
Progress == Open ~> ~Open
PreciseStop == [][state' = "stopping" /\ state # state' => stop = head]_vars
SuccessOnly == [][committed # committed' => state' = "done" /\ head \in sent]_vars
NoRetry == [][state' = "running" /\ state # state' => head \notin sent]_vars
=============================================================================
