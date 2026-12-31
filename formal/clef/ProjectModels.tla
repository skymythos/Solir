-------------------------- MODULE ProjectModels --------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES revision, saved, seen, receipt, purpose, frozen, selected
vars == <<revision, saved, seen, receipt, purpose, frozen, selected>>
Windows == {1, 2}
Defaults == {"inherit", "fast", "deep"}
Purposes == {"new", "manual", "task", "reviewed", "resume", "provider", "project"}
Pinned == Purposes \ {"new", "manual"}
Selected == Pinned \cup {"base", "proposed", "fast", "deep", "none"}
Fallback(p) == IF p = "new" THEN "base" ELSE "proposed"
Choice(p) ==
  CASE Fault = p -> "base"
    [] p \in Pinned -> p
    [] saved = "inherit" -> Fallback(p)
    [] Fault = "omit" -> Fallback(p)
    [] OTHER -> saved

Init ==
  /\ revision = 0 /\ saved = "inherit"
  /\ seen = [w \in Windows |-> 0] /\ receipt = "none"
  /\ purpose = "none" /\ frozen = "inherit" /\ selected = "none"
Refresh(w) ==
  /\ seen' = [seen EXCEPT ![w] = revision]
  /\ UNCHANGED <<revision, saved, receipt, purpose, frozen, selected>>
Save(w, next, ok) ==
  LET fresh == seen[w] = revision
      accepted == (fresh \/ Fault = "stale") /\ (ok \/ Fault = "storage")
  IN
  /\ revision < 2
  /\ receipt' = IF ~fresh THEN "conflict" ELSE IF ok THEN "saved" ELSE "failed"
  /\ revision' = IF accepted THEN revision + 1 ELSE revision
  /\ saved' = IF accepted THEN next ELSE saved
  /\ seen' = IF accepted THEN [seen EXCEPT ![w] = revision'] ELSE seen
  /\ selected' = IF Fault = "retarget" /\ purpose # "none" THEN "base" ELSE selected
  /\ UNCHANGED <<purpose, frozen>>
Launch(p) ==
  /\ purpose = "none" /\ purpose' = p
  /\ frozen' = saved /\ selected' = Choice(p)
  /\ UNCHANGED <<revision, saved, seen, receipt>>
Next ==
  \/ \E w \in Windows : Refresh(w)
  \/ \E w \in Windows, d \in Defaults, ok \in BOOLEAN : Save(w,d,ok)
  \/ \E p \in Purposes : Launch(p)
Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ revision \in 0..2 /\ saved \in Defaults /\ seen \in [Windows -> 0..revision]
  /\ receipt \in {"none","conflict","saved","failed"}
  /\ purpose \in Purposes \cup {"none"} /\ frozen \in Defaults /\ selected \in Selected
Published == [][revision' # revision => receipt' = "saved"]_vars
Stable == [][purpose # "none" => UNCHANGED <<purpose, frozen, selected>>]_vars
Matching == (purpose \in {"new","manual"} /\ frozen # "inherit") => selected = frozen
FallbackUsed == (purpose \in {"new","manual"} /\ frozen = "inherit") => selected = Fallback(purpose)
Isolated == purpose \in Pinned => selected = purpose
ReachAutomatic == ~(selected = "fast" /\ purpose = "new" /\ saved = "deep")
ReachReset == ~(purpose = "manual" /\ revision = 2 /\ saved = "inherit" /\ frozen = "deep")
ReachConflict == ~(receipt = "conflict" /\ saved = "fast" /\ seen[2] = 0)
ReachFailed == ~(receipt = "failed" /\ selected = "reviewed")
ReachResume == ~(purpose = "resume" /\ selected = "resume" /\ frozen = "fast")
==========================================================================
