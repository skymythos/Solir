-------------------------- MODULE RunLifecycle --------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Runs, Tools
VARIABLES head, state, target, committed, reviewed, sent, finished, stop, bound, delivery, goal
vars == <<head,state,target,committed,reviewed,sent,finished,stop,bound,delivery,goal>>
Open == state \in {"accepted","running","stopping","unknown"}
Init == /\ head = 0 /\ state = "idle" /\ target = 0 /\ committed = 0
        /\ reviewed = [version |-> 0, edit |-> FALSE] /\ sent = {} /\ finished = {} /\ stop = 0
        /\ bound = [run |-> 0, route |-> "same"] /\ delivery = "empty" /\ goal = "off"
Prepare == /\ ~Open
           /\ \E edit \in BOOLEAN : reviewed' = [version |-> head + 1, edit |-> edit]
           /\ UNCHANGED <<head,state,target,committed,sent,finished,stop,bound,delivery>>
ReadyToEdit == head > 0 /\ goal # "active" /\ delivery \notin {"pending","claimed","uncertain"}
Accept == /\ ~Open /\ head < Runs /\ reviewed.version = head + 1
          /\ (reviewed.edit => ReadyToEdit /\ target' = target)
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
           /\ delivery' = "pending"
           /\ \E route \in {"same","change","proposal"} : bound' = [run |-> head, route |-> route]
           /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop>>
ClaimSteer == /\ delivery = "pending" /\ bound.run = head /\ bound.route = "same" /\ CanSteer
              /\ delivery' = "claimed"
              /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop,bound>>
SteerReceipt == /\ delivery = "claimed"
                /\ delivery' \in IF state = "accepted" THEN {"pending"} ELSE {"steered","uncertain","pending"}
                /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop,bound>>
MoveToSide == /\ delivery = "pending" /\ bound.run = head /\ bound.route # "proposal"
              /\ delivery' = "side"
              /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop,bound>>
Advance == /\ delivery = "pending" /\ head = bound.run /\ head < Runs
           /\ state = "done" /\ delivery' = "sent" /\ state' = "accepted"
           /\ head' = head + 1 /\ reviewed' = [version |-> head + 1, edit |-> FALSE]
           /\ UNCHANGED <<target,committed,sent,finished,stop,bound>>
UserAdvance == /\ delivery \in {"pending","uncertain"} /\ ~Open /\ head < Runs
               /\ state \in {"done","failed","stopped"}
               /\ delivery' = "confirmed" /\ state' = "accepted"
               /\ head' = head + 1 /\ reviewed' = [version |-> head + 1, edit |-> FALSE]
               /\ UNCHANGED <<target,committed,sent,finished,stop,bound>>
Reconcile == /\ delivery = "uncertain" /\ delivery' = "recorded"
             /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop,bound>>
SetGoal == /\ goal \in {"off","paused"} /\ state \in {"running","accepted"}
           /\ goal' = "active"
           /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop,bound,delivery>>
PauseGoal == /\ goal = "active" /\ goal' \in {"paused","limited"}
             /\ UNCHANGED <<head,state,target,committed,reviewed,sent,finished,stop,bound,delivery>>
Idle == state = "done" /\ delivery \notin {"pending","uncertain","claimed"} /\ stop # head
ContinueGoal == /\ goal = "active" /\ Idle /\ head < Runs
                /\ head' = head + 1 /\ state' = "accepted" /\ goal' = "limited"
                /\ reviewed' = [version |-> head + 1, edit |-> FALSE]
                /\ UNCHANGED <<target,committed,sent,finished,stop,bound,delivery>>
UpdateGoal == goal' = IF state' \in {"stopping","unknown","failed","stopped"} /\ goal = "active" THEN "paused" ELSE goal
Next == \/ /\ Enqueue \/ MoveToSide \/ ClaimSteer \/ SteerReceipt \/ Advance \/ Prepare \/ Accept \/ Dispatch
              \/ RequestStop \/ Cancel \/ Crash \/ Resolve \/ UserAdvance \/ Reconcile
           /\ UpdateGoal
        \/ SetGoal \/ PauseGoal \/ ContinueGoal
Spec == Init /\ [][Next]_vars /\ WF_vars(Resolve /\ UpdateGoal)
OneActive == (1..head) \ finished = IF Open THEN {head} ELSE {}
Reviewed == Open => reviewed.version = head
EditAtTip == [][head # head' /\ reviewed'.edit =>
                ~Open /\ reviewed' = reviewed /\ reviewed.version = head + 1 /\ target' = target /\ ReadyToEdit]_vars
SingleOwner == [][delivery' = "side" /\ delivery # delivery' =>
                 delivery = "pending" /\ bound.run = head /\ head' = head /\ state' = state]_vars
Progress == Open ~> ~Open
PreciseStop == [][state' = "stopping" /\ state # state' => stop = head]_vars
SuccessOnly == [][committed # committed' => state' = "done" /\ head \in sent]_vars
Exclusive == [][(delivery \in {"sent","steered","recorded","confirmed","side"}) => delivery' = delivery]_vars
BoundSuccess == [][delivery' = "sent" /\ delivery # delivery' => state = "done" /\ bound.run = head /\ delivery = "pending"]_vars
SteerLive == [][delivery' = "claimed" /\ delivery # delivery' => CanSteer /\ bound.run = head /\ bound.route = "same"]_vars
ProposalOnly == bound.route = "proposal" => delivery \in {"pending","sent","confirmed"}
NoUnattendedRetry == [][delivery = "uncertain" /\ delivery' # delivery => UserAdvance \/ Reconcile]_vars
GoalGuard == [][goal' = "limited" /\ goal' # goal /\ head' # head => goal = "active" /\ Idle /\ target' = target]_vars
StopPauses == [][state' \in {"unknown","failed","stopped","stopping"} => goal' # "active"]_vars
NoRetry == [][state' = "running" /\ state # state' => head \notin sent]_vars
=============================================================================
