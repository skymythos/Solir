------------------------ MODULE PromptPrediction ------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Last
VARIABLES turn, enabled, native, focused, draft, issued, calls, pending,
          revoked, hint, accepted, sent

vars == <<turn, enabled, native, focused, draft, issued, calls, pending,
          revoked, hint, accepted, sent>>
Turns == 1..Last
Eligible == enabled /\ focused /\ native /\ draft = "empty"
Visible == Eligible /\ hint = turn /\ turn \notin revoked
Init == /\ turn = 1 /\ enabled = TRUE /\ native \in BOOLEAN /\ focused = TRUE
        /\ draft = "empty" /\ issued = {} /\ calls = 0 /\ pending = {}
        /\ revoked = {} /\ hint = 0 /\ accepted = {} /\ sent = 0

Request == /\ Eligible /\ turn \notin issued
           /\ issued' = issued \cup {turn} /\ calls' = calls + 1
           /\ pending' = pending \cup {turn}
           /\ UNCHANGED <<turn, enabled, native, focused, draft, revoked, hint, accepted, sent>>

Finish(t) == /\ t \in pending /\ pending' = pending \ {t}
             /\ IF Eligible /\ turn = t /\ t \notin revoked
                THEN hint' \in {0,t}
                ELSE hint' = hint
             /\ UNCHANGED <<turn, enabled, native, focused, draft, issued, calls, revoked, accepted, sent>>

Advance == /\ turn < Last /\ turn' = turn + 1 /\ native' \in BOOLEAN
           /\ hint' = 0 /\ draft' = "empty" /\ revoked' = revoked \cup pending
           /\ UNCHANGED <<enabled, focused, issued, calls, pending, accepted, sent>>

Focus == /\ focused' = ~focused
         /\ UNCHANGED <<turn, enabled, native, draft, issued, calls, pending, revoked, hint, accepted, sent>>

Toggle == /\ enabled' = ~enabled /\ hint' = 0 /\ revoked' = revoked \cup pending
          /\ UNCHANGED <<turn, native, focused, draft, issued, calls, pending, accepted, sent>>

Edit == /\ focused /\ draft' \in {"typed", "empty"}
        /\ UNCHANGED <<turn, enabled, native, focused, issued, calls, pending, revoked, hint, accepted, sent>>

Dismiss == /\ Visible /\ hint' = 0
           /\ UNCHANGED <<turn, enabled, native, focused, draft, issued, calls, pending, revoked, accepted, sent>>

Accept == /\ Visible /\ hint' = 0 /\ draft' = "accepted" /\ accepted' = accepted \cup {turn}
          /\ UNCHANGED <<turn, enabled, native, focused, issued, calls, pending, revoked, sent>>

Send == /\ focused /\ draft # "empty" /\ sent < Last
        /\ draft' = "empty" /\ sent' = sent + 1 /\ hint' = 0 /\ revoked' = revoked \cup {turn}
        /\ UNCHANGED <<turn, enabled, native, focused, issued, calls, pending, accepted>>

Next == Request \/ Advance \/ Focus \/ Toggle \/ Edit \/ Dismiss \/ Accept \/ Send
        \/ \E t \in Turns : Finish(t)
Spec == Init /\ [][Next]_vars /\ \A t \in Turns : WF_vars(Finish(t))

OnlyCurrent == hint # 0 => (hint = turn /\ native /\ enabled /\ hint \in issued \ (revoked \cup accepted))
SingleAttempt == calls = Cardinality(issued) /\ pending \subseteq issued /\ accepted \subseteq issued
OnlyNative == [][(issued' # issued) => (native /\ enabled /\ focused)]_vars
OnlyDraft == [][(accepted' # accepted) => (Visible /\ sent' = sent /\ draft' = "accepted")]_vars
ExplicitSend == [][(sent' # sent) => (focused /\ draft # "empty" /\ accepted' = accepted)]_vars
NoLateWrite == [][(pending' \subseteq pending /\ pending' # pending) => (draft' = draft /\ sent' = sent)]_vars
Settles == \A t \in Turns : (t \in pending) ~> (t \notin pending)
=============================================================================
