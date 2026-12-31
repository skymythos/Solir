----------------------------- MODULE ProjectFlow -----------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES stage, allowed, cancelled, revision, limit, grant, budget, charged, attempts, active, other
control == <<allowed, cancelled, revision, limit, grant, budget>>
work == <<stage, charged, attempts, active, other>>
vars == <<control, work>>

Valid == allowed /\ ~cancelled /\ revision = 1
Holds == stage \in {"reserved", "running", "unknown", "stopping"}
Capacity == (IF Holds THEN 1 ELSE 0) + (IF other THEN 1 ELSE 0)
Deliverable == stage = "verified" /\ (Valid \/ Fault = "replace")

Init ==
  /\ stage \in {"empty", "repair", "unread"}
  /\ allowed = TRUE /\ cancelled = FALSE /\ revision = 1
  /\ limit = 2 /\ grant \in 0..2 /\ budget = grant
  /\ charged = 0 /\ attempts = 0
  /\ active = FALSE /\ other \in BOOLEAN

Reserve ==
  /\ stage \in {"empty", "repair"} \/ (stage = "unread" /\ Fault = "unread")
  /\ Valid /\ Capacity < limit
  /\ (charged < grant /\ charged < budget) \/ (stage = "empty" /\ Fault = "empty")
  /\ stage' = "reserved"
  /\ charged' = charged + 1
  /\ UNCHANGED <<control, attempts, active, other>>

Launch ==
  /\ stage = "reserved"
  /\ Valid \/ Fault = "unchecked"
  /\ charged <= budget \/ Fault = "shrunken"
  /\ Capacity <= limit
  /\ stage' = "running"
  /\ active' = TRUE
  /\ attempts' = attempts + 1
  /\ UNCHANGED <<control, charged, other>>

Stop ==
  /\ ~cancelled
  /\ cancelled' = TRUE
  /\ stage' = IF active /\ Fault # "early" THEN "stopping" ELSE "cancelled"
  /\ UNCHANGED <<allowed, revision, limit, grant, budget, charged, attempts, active, other>>

Revoke ==
  /\ allowed /\ allowed' = FALSE
  /\ UNCHANGED <<work, cancelled, revision, limit, grant, budget>>

Replace ==
  /\ revision = 1 /\ revision' = 2
  /\ UNCHANGED <<work, cancelled, allowed, limit, grant, budget>>

Shrink ==
  /\ limit = 2 /\ limit' = 1
  /\ UNCHANGED <<work, cancelled, allowed, revision, grant, budget>>

ChangeBudget ==
  /\ budget' \in 0..2 /\ budget' # budget
  /\ UNCHANGED <<work, cancelled, allowed, revision, limit, grant>>

ToggleOther ==
  /\ other \/ Capacity < limit
  /\ other' = ~other
  /\ UNCHANGED <<control, stage, charged, attempts, active>>

Crash ==
  /\ stage \in {"running", "stopping"}
  /\ stage' = "unknown"
  /\ UNCHANGED <<control, charged, attempts, active, other>>

Receipt ==
  /\ active /\ active' = FALSE
  /\ stage' \in IF Valid /\ stage = "running" THEN {"verified", "repair", "empty", "unread", "failed"}
                ELSE {"closed"}
  /\ UNCHANGED <<control, charged, attempts, other>>

Next ==
  \/ Reserve \/ Launch \/ Stop \/ Revoke \/ Replace \/ Shrink
  \/ ChangeBudget \/ ToggleOther \/ Crash \/ Receipt

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stage \in {"empty", "repair", "reserved", "running", "stopping", "cancelled",
                "unknown", "unread", "verified", "failed", "closed"}
  /\ <<allowed, cancelled, active, other>> \in BOOLEAN \X BOOLEAN \X BOOLEAN \X BOOLEAN
  /\ limit \in 1..2 /\ revision \in 1..2 /\ grant \in 0..2 /\ budget \in 0..2
  /\ charged \in Nat /\ attempts \in Nat
Metered == attempts <= charged /\ charged <= grant
SlotOwned == active => Holds
GoodDelivery == Deliverable => revision = 1 /\ ~cancelled /\ allowed
FinalGate ==
  [][active' /\ ~active => Valid /\ charged = attempts + 1 /\ charged <= budget
       /\ attempts' = charged /\ Capacity <= limit]_vars
MonotoneCharge ==
  [][charged' = charged \/ (charged' = charged + 1 /\ charged' <= budget /\ charged' <= grant)]_vars
BoundedIncrease == [][Capacity' > Capacity => Capacity' <= limit]_vars
ReadBeforeRetry == [][charged' > charged => stage \in {"empty", "repair"}]_vars
AfterCancel == [][cancelled => ~active' \/ active]_vars

ReachCombo == ~(cancelled /\ limit = 1 /\ budget = 0 /\ other /\ stage = "unknown" /\ active)
ReachUnread == ~(stage = "unread" /\ grant > charged /\ attempts > 0)
ReachRepairs == ~(attempts = 2 /\ stage = "verified")
=============================================================================
