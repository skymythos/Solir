-------------------------- MODULE RunLifecycle --------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Runs, Tools
VARIABLES head, state, target, committed, reviewed, sent, finished, stop, bound, delivery
vars == <<head,state,target,committed,reviewed,sent,finished,stop,bound,delivery>>
Open == state \in {"accepted","running","stopping","unknown"}
Init == /\ head = 0 /\ state = "idle" /\ target = 0 /\ committed = 0
        /\ reviewed = 0 /\ sent = {} /\ finished = {} /\ stop = 0
        /\ bound = 0 /\ delivery = "empty"
Prepare == /\ ~Open /\ reviewed' = head + 1
           /\ UNCHANGED <<head,state,target,committed,sent,finished,stop,bound,delivery>>
Accept == /\ ~Open /\ head < Runs /\ reviewed = head + 1
          /\ head' = head + 1 /\ target' \in Tools /\ state' = "accepted"
          /\ UNCHANGED <<committed,reviewed,sent,finished,stop,bound,delivery>>
Dispatch == /\ state = "accepted" /\ head \notin sent
            /\ state' = "running" /\ sent' = sent \cup {head}
            /\ UNCHANGED <<head,target,committed,reviewed,finished,stop,bound,delivery>>
RequestStop == /\ Open /\ stop' = head
               /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,bound,delivery>>
Cancel == /\ state \in {"running","accepted"} /\ stop = head
          /\ state' = "stopping"
          /\ UNCHANGED <<head,target,committed,reviewed,sent,finished,stop,bound,delivery>>
Crash == /\ Open /\ state' = "unknown"
         /\ UNCHANGED <<head,target,committed,reviewed,sent,finished,stop,bound,delivery>>
Finish(r) == /\ Open /\ r = head /\ r \notin finished
             /\ state' \in IF state = "running" THEN {"done","failed"} ELSE {"failed","stopped"}
             /\ finished' = finished \cup {r}
             /\ committed' = IF state' = "done" THEN target ELSE committed
             /\ UNCHANGED <<head,target,reviewed,sent,stop,bound,delivery>>
Resolve == \E r \in 1..Runs : Finish(r)
CanSteer == state \in {"accepted","running"}
Enqueue == /\ delivery = "empty" /\ CanSteer
           /\ bound' = head /\ delivery' = "pending"
           /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop>>
ClaimSteer == /\ delivery = "pending" /\ bound = head /\ CanSteer
              /\ delivery' = "claimed"
              /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop,bound>>
SteerReceipt == /\ delivery = "claimed"
                /\ delivery' \in IF state = "accepted" THEN {"pending"} ELSE {"steered","uncertain","pending"}
                /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop,bound>>
Advance == /\ delivery = "pending" /\ head = bound /\ head < Runs
           /\ state = "done" /\ delivery' = "sent" /\ state' = "accepted"
           /\ head' = head + 1 /\ reviewed' = head + 1
           /\ UNCHANGED <<target,committed,sent,finished,stop,bound>>
Next == Enqueue \/ ClaimSteer \/ SteerReceipt \/ Advance \/ Prepare \/ Accept \/ Dispatch \/ RequestStop \/ Cancel \/ Crash \/ Resolve
Spec == Init /\ [][Next]_vars /\ WF_vars(Resolve)
OneActive == (1..head) \ finished = IF Open THEN {head} ELSE {}
Reviewed == Open => reviewed = head
Progress == Open ~> ~Open
PreciseStop == [][state' = "stopping" /\ state # state' => stop = head]_vars
SuccessOnly == [][committed # committed' => state' = "done" /\ head \in sent]_vars
Exclusive == [][(delivery \in {"sent","steered","uncertain"}) => delivery' = delivery]_vars
BoundSuccess == [][delivery' = "sent" /\ delivery # delivery' => state = "done" /\ bound = head /\ delivery = "pending"]_vars
SteerLive == [][delivery' = "claimed" /\ delivery # delivery' => CanSteer /\ bound = head]_vars
NoRetry == [][state' = "running" /\ state # state' => head \notin sent]_vars
=============================================================================
