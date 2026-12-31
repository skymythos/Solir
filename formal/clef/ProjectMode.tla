-------------------------- MODULE ProjectMode --------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES revision, global, local, repairs, view, draft, receipt, sent
policy == <<revision, global, local, repairs>>
vars == <<policy, view, draft, receipt, sent>>
Windows == {1, 2}
Modes == {"auto", "manual"}
Overrides == Modes \cup {"inherit"}
Effective == IF local = "inherit" THEN global ELSE local
Empty == [rev |-> 0, mode |-> "manual"]
Current == [rev |-> revision, mode |-> Effective]
Reconcile(mode, chosen) ==
  IF draft = "empty" THEN "empty"
  ELSE IF draft = "manual" /\ ~chosen /\ Fault # "elevate" THEN "manual"
  ELSE mode

Init ==
  /\ revision = 1 /\ global = "auto" /\ local = "inherit" /\ repairs = 0
  /\ view = [w \in Windows |-> Empty] /\ receipt = Empty
  /\ draft = "empty" /\ sent = FALSE

Read(w) ==
  /\ view' = [view EXCEPT ![w] = Current]
  /\ draft' = IF w = 1 THEN Reconcile(Effective, FALSE) ELSE draft
  /\ UNCHANGED <<policy, receipt, sent>>

Wait ==
  /\ receipt = Empty /\ receipt' = Current
  /\ UNCHANGED <<policy, view, draft, sent>>

Reply ==
  /\ receipt # Empty /\ receipt' = Empty
  /\ view' = IF receipt.rev >= view[1].rev \/ Fault = "late"
             THEN [view EXCEPT ![1] = receipt] ELSE view
  /\ draft' = IF view'[1] = view[1] THEN draft ELSE Reconcile(view'[1].mode, FALSE)
  /\ UNCHANGED <<policy, sent>>

Edit(w) ==
  /\ revision < 3 /\ view[w].rev > 0
  /\ view[w].rev = revision \/ Fault = "overwrite"
  /\ revision' = revision + 1
  /\ \/ /\ local' \in Overrides /\ local' # local /\ global' = global
        /\ repairs' = IF Fault = "reset" THEN 1 ELSE repairs
     \/ /\ global' \in Modes /\ global' # global /\ local' = local
        /\ UNCHANGED repairs
     \/ /\ repairs' = 1 - repairs /\ global' = global
        /\ local' = IF Fault = "promote" THEN "auto" ELSE local
  /\ view' = [view EXCEPT ![w] = Current']
  /\ sent' = IF Fault = "implicit" THEN TRUE ELSE sent
  /\ draft' = IF w = 1 THEN Reconcile(Effective', local' # local) ELSE draft
  /\ UNCHANGED receipt

Type ==
  /\ draft' = IF draft = "empty" THEN view[1].mode ELSE "empty"
  /\ UNCHANGED <<policy, view, receipt, sent>>

ChooseAuto ==
  /\ draft = "manual" /\ view[1].mode = "auto"
  /\ draft' = "auto"
  /\ UNCHANGED <<policy, view, receipt, sent>>

Submit ==
  /\ draft # "empty" /\ ~sent /\ view[1].rev > 0
  /\ draft = "auto" \/ Fault \in {"manual", "unreviewed"}
  /\ view[1].mode = "auto" \/ Fault = "manual"
  /\ view[1].rev = revision \/ Fault = "stale"
  /\ Effective = "auto" \/ Fault = "manual"
  /\ sent' = TRUE
  /\ UNCHANGED <<policy, view, receipt, draft>>

Next == (\E w \in Windows : Read(w) \/ Edit(w)) \/ Type \/ ChooseAuto \/ Wait \/ Reply \/ Submit
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ revision \in 1..3 /\ global \in Modes /\ local \in Overrides /\ repairs \in 0..1
  /\ view \in [Windows -> [rev : 0..revision, mode : Modes]]
  /\ receipt \in [rev : 0..revision, mode : Modes]
  /\ sent \in BOOLEAN /\ draft \in Modes \cup {"empty"}
  /\ \A w \in Windows : view[w].rev = revision => view[w].mode = Effective
FreshWrite == [][revision' # revision =>
  \E w \in Windows : view'[w].rev = revision' /\ view[w].rev = revision]_vars
Independent == [][repairs' # repairs => UNCHANGED <<global, local>>]_vars
Monotone == [][view'[1].rev >= view[1].rev]_vars
Explicit == [][sent' # sent => draft # "empty" /\ UNCHANGED policy]_vars
Authorized == [][sent' # sent => draft = "auto" /\ Effective = "auto" /\ view[1] = Current]_vars
PreserveDraft == [][(draft = "manual" /\ draft' = "auto") =>
  ChooseAuto \/ (local' # local /\ view'[1] = Current' /\ Effective' = "auto")]_vars

WorkspaceRoute ==
  IF view[1].rev = 0 THEN "pending"
  ELSE IF (view[1].mode = "manual" \/ draft = "manual") /\ Fault # "bypass"
       THEN "propose"
       ELSE IF Fault = "promoteRoot" THEN "coordinate" ELSE "workspace"
SuggestFirst == (view[1].rev > 0 /\ (view[1].mode = "manual" \/ draft = "manual"))
                => WorkspaceRoute = "propose"
KeepWorkspace == (view[1] = Current /\ Effective = "auto" /\ draft = "empty")
                 => WorkspaceRoute = "workspace"

ReachAuto == ~(sent /\ revision = 1)
ReachManual == ~(view[1].mode = "auto" /\ Effective = "manual" /\ draft = "auto")
ReachReset == ~(global = "manual" /\ local = "auto" /\ sent)
ReachDraft == ~(draft = "manual" /\ view[1] = Current /\ Effective = "auto")
ReachConflict == ~(receipt.rev = 1 /\ view[1].rev = 3 /\ view[2].rev = 2)
========================================================================
