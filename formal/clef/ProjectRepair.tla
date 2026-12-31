--------------------------- MODULE ProjectRepair ---------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES mode, scheduled, permit, phase, event, drift, reply, seen, runs, effect, restarted, retry
watch == <<mode, scheduled, permit, event, restarted, retry>>
ledger == <<seen, runs, effect>>
vars == <<watch, phase, drift, reply, ledger>>
Modes == {"off", "shadow", "active"}
Events == {"check", "review"}
Changes == {"project", "thread", "head", "pr", "event", "scope", "policy", "stopped",
            "revoked", "budget", "busy", "resolved", "credential", "dirty"}
Replies == {"repair", "abstain", "push", "grant"}
Live == phase \in {"pending", "answered", "verified", "held"}
Current == drift = "none" \/ Fault = drift
Init ==
  /\ mode \in Modes /\ scheduled \in BOOLEAN /\ permit \in BOOLEAN
  /\ phase = "observed" /\ event \in Events /\ retry = "first" /\ drift = "none" /\ reply = "none"
  /\ seen = {} /\ runs = 0 /\ effect = "none" /\ restarted = FALSE

Observe ==
  /\ phase = "observed"
  /\ phase' = IF (scheduled \/ Fault = "unscheduled") /\ mode # "off" /\
                  ((event \notin seen /\ (seen = {} \/ Fault = "headBudget")) \/
                   (retry = "differentThread" /\ Fault = "perThread"))
              THEN "pending" ELSE "done"
  /\ UNCHANGED <<watch, drift, reply, ledger>>

Answer ==
  /\ phase = "pending" /\ reply' \in Replies
  /\ phase' = IF (mode = "active" \/ Fault = "shadow") /\
                  (permit \/ Fault = "watch") /\ (reply' = "repair" \/ Fault = reply')
              THEN "answered" ELSE "done"
  /\ UNCHANGED <<watch, drift, ledger>>

Invalidate ==
  /\ Live /\ drift = "none" /\ drift' \in Changes
  /\ UNCHANGED <<watch, phase, reply, ledger>>

ReadWatch ==
  /\ phase = "answered" /\ phase' = IF Current THEN "verified" ELSE "done"
  /\ UNCHANGED <<watch, drift, reply, ledger>>

Reserve ==
  /\ phase = "verified" \/ (phase = "answered" /\ Fault = "skipRead")
  /\ Current /\ phase' = "held"
  /\ seen' = IF Fault = "early" THEN seen ELSE seen \cup {event}
  /\ UNCHANGED <<watch, drift, reply, runs, effect>>

Publish ==
  /\ phase = "held" /\ Current /\ phase' = "done"
  /\ runs' = runs + 1
  /\ effect' = IF reply = "repair" THEN "local" ELSE reply
  /\ UNCHANGED <<watch, drift, reply, seen>>

Abort ==
  /\ Live /\ phase' = "done"
  /\ UNCHANGED <<watch, drift, reply, ledger>>

Restart ==
  /\ ~restarted /\ restarted' = TRUE /\ phase' = "done"
  /\ permit' = (permit /\ Fault = "restore")
  /\ seen' = IF Fault = "volatile" THEN {} ELSE seen
  /\ UNCHANGED <<mode, scheduled, event, drift, reply, runs, effect, retry>>

Redeliver ==
  /\ phase = "done" /\ retry = "first" /\ seen # {}
  /\ retry' \in {"sameThread", "differentThread"}
  /\ event' \in Events /\ phase' = "observed" /\ reply' = "none"
  /\ UNCHANGED <<mode, scheduled, permit, drift, ledger, restarted>>

Advance == Observe \/ Answer \/ ReadWatch \/ Reserve \/ Publish \/ Abort
Next ==
  \/ Advance \/ Invalidate \/ Restart \/ Redeliver
  \/ phase = "done" /\ UNCHANGED vars
Spec == Init /\ [][Next]_vars /\ WF_vars(Advance)

TypeOK ==
  /\ mode \in Modes /\ scheduled \in BOOLEAN /\ permit \in BOOLEAN
  /\ phase \in {"observed", "pending", "answered", "verified", "held", "done"}
  /\ event \in Events /\ drift \in Changes \cup {"none"} /\ reply \in Replies \cup {"none"}
  /\ seen \subseteq Events /\ runs \in 0..2 /\ effect \in {"none", "local", "grant", "push"}
  /\ restarted \in BOOLEAN /\ retry \in {"first", "sameThread", "differentThread"}
EnabledOnly == Live => scheduled /\ mode # "off"
OptedIn == phase = "held" => mode = "active" /\ permit
NoRestoredGrant == restarted => ~permit
LocalOnly == effect \in {"none", "local"}
Once == runs <= 1
Rechecked == [][phase # "held" /\ phase' = "held" => phase = "verified" /\ drift = "none"]_vars
Bound == [][runs' > runs => phase = "held" /\ drift = "none" /\ event \in seen]_vars
Durable == [][seen \subseteq seen']_vars
Settles == Live ~> phase = "done"
ReachRepair == ~(runs = 1 /\ effect = "local")
ReachNotice == ~(phase = "done" /\ ~permit /\ mode = "active" /\ reply = "repair" /\ ~restarted)
ReachStale == ~(phase = "done" /\ drift = "head" /\ seen # {} /\ runs = 0)
ReachRecovery == ~(phase = "done" /\ restarted /\ seen # {} /\ event = "review" /\ retry # "first" /\ runs = 0)
ReachReviewFirst == ~(retry = "first" /\ event = "review" /\ runs = 1)
ReachShadowReview == ~(mode = "shadow" /\ phase = "done" /\ event = "review" /\ reply = "repair" /\ seen = {})
ReachOtherThread == ~(retry = "differentThread" /\ phase = "done" /\ event \notin seen /\ runs = 1)
ReachDuplicate == ~(phase = "observed" /\ event \in seen /\ runs = 1)
=============================================================================
