namespace Projects

inductive Phase where
  | pending | claimed | armed | unknown | received | recorded | settled | closed
  deriving DecidableEq

structure Wake where
  phase : Phase
  sent : Nat
  published : Nat
  live : Bool

inductive Step : Wake → Wake → Prop where
  | claim : Step ⟨.pending, n, p, true⟩ ⟨.claimed, n, p, true⟩
  | arm : Step ⟨.claimed, n, p, true⟩ ⟨.armed, n, p, true⟩
  | crashBefore : Step ⟨.armed, n, p, l⟩ ⟨.unknown, n, p, l⟩
  | acceptedLost : Step ⟨.armed, n, p, true⟩ ⟨.unknown, n + 1, p, true⟩
  | accepted : Step ⟨.armed, n, p, true⟩ ⟨.received, n + 1, p, true⟩
  | found : Step ⟨.unknown, n + 1, p, l⟩ ⟨.received, n + 1, p, l⟩
  | confirmStop : Step ⟨.unknown, n, p, l⟩ ⟨.closed, n, p, false⟩
  | publish : Step ⟨.received, n, p, true⟩ ⟨.recorded, n, p + 1, true⟩
  | settle : Step ⟨.recorded, n, p, l⟩ ⟨.settled, n, p, l⟩
  | revoke : Step ⟨q, n, p, true⟩ ⟨q, n, p, false⟩
  | repeat (w) : Step w w

inductive Reach : Wake → Prop where
  | initial : Reach ⟨.pending, 0, 0, true⟩
  | advance : Reach x → Step x y → Reach y

def Valid (w : Wake) : Prop :=
  w.sent ≤ 1 ∧ w.published ≤ w.sent ∧
  (w.phase = .pending ∨ w.phase = .claimed ∨ w.phase = .armed → w.sent = 0) ∧
  (w.phase = .unknown → w.published = 0) ∧
  (w.phase = .received → w.sent = 1 ∧ w.published = 0) ∧
  (w.phase = .recorded ∨ w.phase = .settled → w.published = 1)

theorem preserved {a b : Wake} (h : Valid a) (t : Step a b) : Valid b := by
  cases t <;> simp_all [Valid] <;> omega

theorem reachable_valid {w} (h : Reach w) : Valid w := by
  induction h with
  | initial => simp [Valid]
  | advance _ step ih => exact preserved ih step

theorem at_most_once {w} (h : Reach w) : w.sent ≤ 1 ∧ w.published ≤ 1 := by
  have v := reachable_valid h
  exact ⟨v.1, Nat.le_trans v.2.1 v.1⟩

theorem settlement_has_receipt {w} (h : Reach w) (done : w.phase = .settled) :
    w.sent = 1 ∧ w.published = 1 := by
  obtain ⟨sent, counted, _, _, _, recorded⟩ := reachable_valid h
  have p := recorded (Or.inr done)
  omega

theorem no_late_effect {a b : Wake} (s : Step a b) (stale : a.live = false) :
    b.sent = a.sent ∧ b.published = a.published := by
  cases s <;> simp_all

theorem no_unknown_replay {a b : Wake} (s : Step a b) (c : a.phase = .unknown) :
    b.sent = a.sent ∧ (b.phase = .unknown ∨ b.phase = .received ∨ b.phase = .closed) := by
  cases s <;> simp_all

theorem recovered_witness : Reach ⟨.settled, 1, 1, true⟩ :=
  .advance (.advance (.advance (.advance (.advance (.advance .initial .claim) .arm)
    .acceptedLost) .found) .publish) .settle

def visible (w : Wake) := (w.phase, w.live, w.published)

theorem ambiguous_receipt :
    ∃ a b, Reach a ∧ Reach b ∧ visible a = visible b ∧ a.sent = 0 ∧ b.sent = 1 := by
  refine ⟨⟨.unknown, 0, 0, true⟩, ⟨.unknown, 1, 0, true⟩, ?_, ?_, rfl, rfl, rfl⟩
  · exact .advance (.advance (.advance .initial .claim) .arm) .crashBefore
  · exact .advance (.advance (.advance .initial .claim) .arm) .acceptedLost

theorem no_blind_exactly_once :
    ¬ ∃ policy : Phase × Bool × Nat → Nat,
      ∀ w, Reach w → w.phase = .unknown → w.sent + policy (visible w) = 1 := by
  rintro ⟨policy, h⟩
  have a := h ⟨.unknown, 0, 0, true⟩ (.advance (.advance (.advance .initial .claim) .arm) .crashBefore) rfl
  have b := h ⟨.unknown, 1, 0, true⟩ (.advance (.advance (.advance .initial .claim) .arm) .acceptedLost) rfl
  simp [visible] at a b
  omega

def reserve (active limit batch : Nat) : Option Nat :=
  if 0 < batch ∧ active + batch ≤ limit then some (active + batch) else none

theorem admission_bound {a l b n} (h : reserve a l b = some n) :
    a < n ∧ n ≤ l ∧ n = a + b := by
  unfold reserve at h
  split at h <;> simp_all <;> omega

theorem over_capacity_blocks {a l b} (h : l ≤ a) : reserve a l b = none := by
  simp [reserve]
  omega

theorem last_slot_unique {a l b n c} (h : reserve a l b = some n) (last : a + 1 = l) :
    reserve n l c = none := by
  have k := admission_bound h
  apply over_capacity_blocks
  omega

def charge (used grant current : Nat) : Option Nat :=
  reserve used (min grant current) 1

theorem charged_once {used grant current next} (h : charge used grant current = some next) :
    next = used + 1 ∧ next ≤ grant ∧ next ≤ current := by
  obtain ⟨_, bound, exactCharge⟩ := admission_bound (a := used) (l := min grant current) (b := 1) h
  exact ⟨exactCharge, Nat.le_trans bound (Nat.min_le_left _ _),
    Nat.le_trans bound (Nat.min_le_right _ _)⟩

theorem zero_repairs (used limit : Nat) :
    charge used 0 limit = none ∧ charge used limit 0 = none := by
  simp [charge, reserve]

structure Batch where
  reserved : Nat
  running : Nat
  held : Nat
  finished : Nat
  charged : Nat

def Batch.valid (b : Batch) (grant : Nat) : Prop :=
  b.charged = b.reserved + b.running + b.held + b.finished ∧ b.charged ≤ grant

inductive BatchStep (grant current : Nat) : Batch → Batch → Prop where
  | reserve (ok : charge n grant current = some (n + 1)) :
      BatchStep grant current ⟨r, a, h, f, n⟩ ⟨r + 1, a, h, f, n + 1⟩
  | abandon :
      BatchStep grant current ⟨r + 1, a, h, f, n + 1⟩ ⟨r, a, h, f, n⟩
  | launch (ok : n ≤ current) :
      BatchStep grant current ⟨r + 1, a, h, f, n⟩ ⟨r, a + 1, h, f, n⟩
  | finish :
      BatchStep grant current ⟨r, a + 1, h, f, n⟩ ⟨r, a, h, f + 1, n⟩
  | inspect :
      BatchStep grant current ⟨r, a + 1, h, f, n⟩ ⟨r, a, h + 1, f, n⟩
  | confirm :
      BatchStep grant current ⟨r, a, h + 1, f, n⟩ ⟨r, a, h, f + 1, n⟩

theorem batch_conserved {g l a b} (step : BatchStep g l a b) (v : a.valid g) : b.valid g := by
  cases step with
  | reserve ok =>
    have bound := charged_once ok
    simp only [Batch.valid] at *
    omega
  | _ => simp only [Batch.valid] at * <;> omega

inductive BatchReach (grant : Nat) : Batch → Prop where
  | init : BatchReach grant ⟨0, 0, 0, 0, 0⟩
  | step : BatchReach grant a → BatchStep grant current a b → BatchReach grant b

theorem batch_valid {g b} (h : BatchReach g b) : b.valid g := by
  induction h with
  | init => simp [Batch.valid]
  | step _ transition ih => exact batch_conserved transition ih

theorem batch_bound {g b} (h : BatchReach g b) : b.running + b.held + b.finished ≤ g := by
  have bound := batch_valid h
  unfold Batch.valid at bound
  omega

theorem batch_launch_current {g l a b} (step : BatchStep g l a b)
    (launch : b.running > a.running) : b.charged ≤ l := by
  cases step <;> simp at * <;> omega

theorem no_refund_after_start {g l a b} (step : BatchStep g l a b)
    (refund : b.charged < a.charged) :
    b.reserved + 1 = a.reserved ∧ b.running = a.running ∧ b.held = a.held ∧ b.finished = a.finished := by
  cases step <;> simp at * <;> omega

inductive Outcome where
  | running | done | stopped | failed | unknown
  deriving DecidableEq

def permitsLaunch (receipt : Nat → Outcome) (origin : Nat) : Bool :=
  receipt origin == .running || receipt origin == .done

theorem no_revival {origin next : Nat} (receipt : Nat → Outcome)
    (stopped : receipt origin = .stopped) (other : origin ≠ next) (status : Outcome) :
    permitsLaunch (fun id => if id = next then status else receipt id) origin = false := by
  simp [permitsLaunch, other, stopped]

theorem latest_cannot_decide :
    ¬ ∃ decideLaunch : Outcome → Bool, ∀ (receipt : Nat → Outcome),
        decideLaunch (receipt 1) = permitsLaunch receipt 0 := by
  rintro ⟨decideLaunch, implements⟩
  have done := implements (fun _ => .done)
  have stopped := implements (fun i => if i = 0 then .stopped else .done)
  simp [permitsLaunch] at done stopped
  simp [done] at stopped

def retryEmpty (expectsEdit : Bool) (outcome : Outcome) (files : Option Nat) : Bool :=
  expectsEdit && outcome == .done && files == some 0

theorem retry_requires_known_empty {edit outcome files}
    (h : retryEmpty edit outcome files = true) :
    edit = true ∧ outcome = .done ∧ files = some 0 := by
  simpa [retryEmpty, and_assoc] using h

theorem unread_blocks_retry (edit : Bool) (outcome : Outcome) :
    retryEmpty edit outcome none = false := by
  simp [retryEmpty]

def stageReply (edit held active : Bool) (outcome : Outcome) (latest answer : Nat) : Bool :=
  !edit && !held && active && outcome == .done && latest == answer

theorem reply_matches_followup {edit held active outcome latest answer}
    (ok : stageReply edit held active outcome latest answer = true) :
    edit = false ∧ held = false ∧ active = true ∧ outcome = .done ∧ latest = answer := by
  simpa [stageReply, and_assoc] using ok

theorem read_followup_available (run : Nat) :
    stageReply false false true .done run run = true := by
  simp [stageReply]

def mayReoffer (receipt : Option Bool) (bound : List Bool) (saved now : Nat) : Bool :=
  receipt == some false && saved == now && !bound.isEmpty && bound.all (!·)

theorem reoffer_is_unsent {receipt bound saved now}
    (h : mayReoffer receipt bound saved now = true) :
    receipt = some false ∧ saved = now ∧ bound ≠ [] ∧ ∀ slot ∈ bound, slot = false := by
  simpa [mayReoffer, and_assoc] using h

theorem cannot_reoffer_unknown (bound : List Bool) (saved now : Nat) :
    mayReoffer none bound saved now = false := by
  simp [mayReoffer]

structure ThreadResult where
  reservedEdit : Bool
  reportedEdit : Bool
  completed : Bool
  patch : Bool
  deriving DecidableEq

def editors (rs : List ThreadResult) := rs.filter (·.reportedEdit)
def observations (rs : List ThreadResult) := rs.filter (fun r => !r.reportedEdit)

def reviewReady (rs : List ThreadResult) : Bool :=
  !(editors rs).isEmpty && rs.all fun r =>
    r.completed && decide (r.reservedEdit = r.reportedEdit) &&
      decide (r.patch = r.reportedEdit)

theorem review_complete {rs} (ready : reviewReady rs = true) :
    editors rs ≠ [] ∧ ∀ r ∈ rs, r.completed = true ∧
      r.reservedEdit = r.reportedEdit ∧ r.patch = r.reportedEdit := by
  simpa [reviewReady, and_assoc] using ready

theorem only_edit_sources {rs r} (ready : reviewReady rs = true) (source : r ∈ editors rs) :
    r.reservedEdit = true ∧ r.patch = true ∧ r.completed = true := by
  obtain ⟨mem, edit⟩ := List.mem_filter.mp source
  obtain ⟨done, same, patch⟩ := (review_complete ready).2 r mem
  exact ⟨same.trans edit, patch.trans edit, done⟩

theorem preserve_observation {rs r} (ready : reviewReady rs = true)
    (mem : r ∈ rs) (read : r.reservedEdit = false) :
    r ∈ observations rs ∧ r ∉ editors rs ∧ r.patch = false := by
  obtain ⟨_, same, patch⟩ := (review_complete ready).2 r mem
  have reported := same.symm.trans read
  simp [observations, editors, mem, reported, patch]

theorem mixed_review_ready :
    reviewReady [⟨false, false, true, false⟩, ⟨true, true, true, true⟩] = true := by
  decide

structure Binding where
  project : Nat
  work : Nat
  revision : Nat
  execution : Option Nat
  baseline : Nat
  candidate : Nat
  reviewRevision : Nat
  targetHead : Nat
  verificationRun : Nat
  script : Option Nat
  deriving DecidableEq

structure Evidence where
  source : Option Binding
  finished : Bool
  testsPassed : Bool
  patchPresent : Bool

def deliver (wanted : Binding) (e : Evidence) : Bool :=
  decide (e.source = some wanted) && wanted.execution.isSome && wanted.script.isSome &&
  e.finished && e.testsPassed && e.patchPresent

theorem deliver_exact {wanted e} (h : deliver wanted e = true) :
    e.source = some wanted ∧ wanted.execution.isSome = true ∧ wanted.script.isSome = true ∧
    e.finished = true ∧ e.testsPassed = true ∧ e.patchPresent = true := by
  simpa [deliver, and_assoc] using h

theorem superseded_run {old current e} (oldProof : deliver old e = true)
    (diff : old.execution ≠ current.execution) : deliver current e = false := by
  have he := (deliver_exact oldProof).1
  have hn : old ≠ current := fun h => diff (congrArg Binding.execution h)
  simp [deliver, he, hn]

theorem missing_source_blocks_delivery {wanted : Binding} {e : Evidence} (h : e.source = none) :
    deliver wanted e = false := by
  simp [deliver, h]

theorem missing_run_blocks_delivery {wanted : Binding} (e : Evidence)
    (h : wanted.execution = none) : deliver wanted e = false := by
  simp [deliver, h]

theorem missing_script_blocks_delivery {wanted : Binding} (e : Evidence)
    (h : wanted.script = none) : deliver wanted e = false := by
  simp [deliver, h]

def confirm (live : Binding) (proof : Evidence) (request candidate : Nat) : Bool :=
  deliver live proof && decide (request = live.verificationRun) &&
    decide (candidate = live.candidate)

theorem confirm_exact {live proof request candidate}
    (ok : confirm live proof request candidate = true) :
    proof.source = some live ∧ request = live.verificationRun ∧ candidate = live.candidate := by
  simp [confirm, and_assoc] at ok
  exact ⟨(deliver_exact ok.1).1, ok.2⟩

theorem earlier_confirmation_rejected (old live : Binding) (proof : Evidence)
    (moved : old.verificationRun ≠ live.verificationRun) :
    confirm live proof old.verificationRun old.candidate = false := by
  simp [confirm, moved]

theorem edit_after_review {old live : Binding} {proof : Evidence}
    (original : deliver old proof = true)
    (changed : old.reviewRevision ≠ live.reviewRevision ∨ old.targetHead ≠ live.targetHead) :
    confirm live proof old.verificationRun old.candidate = false := by
  have distinct : old ≠ live := by
    intro eq
    subst live
    simp at changed
  simp [confirm, deliver, (deliver_exact original).1, distinct]

def ciPass (sha : Nat) (required : List Nat) (attempt : Nat → Nat)
    (latest : Nat → Option (Nat × Nat × Bool)) : Bool :=
  !required.isEmpty && required.all (fun k => decide (latest k = some (sha, attempt k, true)))

theorem ci_coverage {sha required attempt latest} (h : ciPass sha required attempt latest = true) :
    required ≠ [] ∧ ∀ k ∈ required, latest k = some (sha, attempt k, true) := by
  simpa [ciPass] using h

theorem ci_unique {a b req attempt latest} (ha : ciPass a req attempt latest = true)
    (hb : ciPass b req attempt latest = true) : a = b := by
  obtain ⟨ne, allA⟩ := ci_coverage ha
  cases req with
  | nil => contradiction
  | cons k ks =>
    have eq := (allA k (by simp)).symm.trans ((ci_coverage hb).2 k (by simp))
    simpa using eq

structure ExecutionPolicy where
  revision : Nat
  globalManual : Bool
  projectManual : Option Bool
  repairs : Nat

def manualMode (p : ExecutionPolicy) : Bool :=
  p.projectManual.getD p.globalManual

def setMode (p : ExecutionPolicy) (seen : Nat) (mode : Option Bool) : ExecutionPolicy :=
  if p.revision = seen then { p with revision := p.revision + 1, projectManual := mode } else p

def automaticSend (p : ExecutionPolicy) (seen : Option Nat) (submitted : Bool) : Bool :=
  submitted && decide (seen = some p.revision) && !manualMode p

theorem automatic_requires_current {p seen submitted}
    (h : automaticSend p seen submitted = true) :
    submitted = true ∧ seen = some p.revision ∧ manualMode p = false := by
  simpa [automaticSend, and_assoc] using h

theorem mode_preserves_repairs (p : ExecutionPolicy) (seen : Nat) (m : Option Bool) :
    (setMode p seen m).repairs = p.repairs := by
  unfold setMode
  split <;> rfl

theorem clear_mode_inherits (p : ExecutionPolicy) :
    manualMode (setMode p p.revision none) = p.globalManual := by
  simp [manualMode, setMode]

theorem stale_mode_ignored {p : ExecutionPolicy} {seen} (m : Option Bool) (h : p.revision ≠ seen) :
    setMode p seen m = p := by
  simp [setMode, h]

theorem manual_blocks_automatic (p : ExecutionPolicy) (seen : Option Nat) (submitted : Bool) :
    automaticSend (setMode p p.revision (some true)) seen submitted = false := by
  simp [automaticSend, manualMode, setMode]

def refreshDraft (p : ExecutionPolicy) (previous : Option Bool) (chosen : Bool) : Bool :=
  manualMode p || (previous.getD false && !chosen)

theorem passive_read_preserves_manual_draft (p : ExecutionPolicy) :
    refreshDraft p (some true) false = true := by
  simp [refreshDraft]

theorem explicit_choice_uses_policy (p : ExecutionPolicy) (previous : Option Bool) :
    refreshDraft p previous true = manualMode p := by
  simp [refreshDraft]

theorem new_draft_uses_policy (p : ExecutionPolicy) :
    refreshDraft p none false = manualMode p := by
  simp [refreshDraft]

structure ProjectOpening where
  localHost : Bool
  hasName : Bool
  existingRoot : Bool
  inspectOnly : Bool
  remote : Bool

def managedOpening (r : ProjectOpening) : Bool :=
  r.localHost && r.hasName && !r.existingRoot && !r.inspectOnly && !r.remote

theorem managed_requires_local_empty (r : ProjectOpening) (h : managedOpening r = true) :
    r.localHost = true ∧ r.existingRoot = false ∧ r.inspectOnly = false ∧ r.remote = false := by
  simp [managedOpening] at h
  exact ⟨h.1.1.1.1, h.1.1.2, h.1.2, h.2⟩

def acceptPreview (active current response : Nat × Nat × Nat) : Bool :=
  active == current && current == response

theorem stale_preview_rejected (active current response : Nat × Nat × Nat)
    (different : active ≠ response) : acceptPreview active current response = false := by
  by_cases same : active = current
  · subst current
    simp [acceptPreview, different]
  · simp [acceptPreview, same]

namespace Journey

structure Key where
  project : Nat
  root : Nat
  child : Nat
  deriving DecidableEq

structure Request where
  owner : Key
  run : Nat
  approval : Nat
  command : Nat
  deriving DecidableEq

inductive Stage where
  | running | pending | ready | executing | done | rejected | stopped
  deriving DecidableEq

structure Job where
  request : Request
  stage : Stage
  calls : Nat

inductive Policy where
  | auto | eligibleFull

def assess (q : Request) : Policy → Job
  | .auto => ⟨q, .pending, 0⟩
  | .eligibleFull => ⟨q, .ready, 0⟩

structure Receipt where
  request : Request
  verified : Bool
  allow : Bool

def record (j : Job) (r : Receipt) : Job :=
  if j.stage = .pending ∧ j.request = r.request ∧ r.verified then
    {j with stage := if r.allow then .ready else .rejected}
  else j

def execute (j : Job) : Job :=
  if j.stage = .ready then {j with stage := .executing, calls := j.calls + 1} else j

theorem eligible_full_no_prompt (q : Request) :
    (assess q .eligibleFull).stage = .ready ∧ (execute (assess q .eligibleFull)).calls = 1 :=
  ⟨rfl, rfl⟩

theorem auto_requires_current_grant (q : Request) (r : Receipt) :
    (execute (record (assess q .auto) r)).calls = 1 ↔
      q = r.request ∧ r.verified = true ∧ r.allow = true := by
  by_cases h : q = r.request
  · cases v : r.verified <;> cases a : r.allow <;> simp [assess, record, execute, h, v, a]
  · simp [assess, record, execute, h]

theorem stale_receipt (j : Job) (r : Receipt) (h : j.request ≠ r.request) :
    record j r = j := by
  simp [record, h]

theorem replaced_run (j : Job) (r : Receipt) (h : j.request.run ≠ r.request.run) :
    record j r = j :=
  stale_receipt j r (fun eq => h (congrArg Request.run eq))

theorem first_decision_wins (j : Job) (r later : Receipt)
    (pending : j.stage = .pending) (same : j.request = r.request) (ok : r.verified = true) :
    record (record j r) later = record j r := by
  cases a : r.allow <;> simp [record, pending, same, ok, a]

theorem execute_once (j : Job) : execute (execute j) = execute j := by
  by_cases h : j.stage = .ready <;> simp [execute, h]

inductive Panel where
  | main | closed | context | overview (project root : Nat) | thread (key : Key)
  deriving DecidableEq

structure Decision where
  origin : Panel
  receipt : Receipt

abbrev Ledger := Key → Job

def overview (k : Key) := Panel.overview k.project k.root

def applyDecision (jobs : Ledger) (d : Decision) : Ledger :=
  fun k =>
    if k = d.receipt.request.owner ∧ (d.origin = overview k ∨ d.origin = .thread k) then
      record (jobs k) d.receipt
    else jobs k

theorem main_chat_cannot_authorize (jobs : Ledger) (r : Receipt) :
    applyDecision jobs ⟨.main, r⟩ = jobs := by
  funext k
  simp [applyDecision, overview]

theorem other_worker_unchanged (jobs : Ledger) (d : Decision) (key : Key)
    (other : key ≠ d.receipt.request.owner) : applyDecision jobs d key = jobs key := by
  simp [applyDecision, other]

def viaThread (d : Decision) : Decision :=
  if d.origin = overview d.receipt.request.owner then
    {d with origin := .thread d.receipt.request.owner}
  else d

theorem same_decision (jobs : Ledger) (d : Decision) :
    applyDecision jobs d = applyDecision jobs (viaThread d) := by
  by_cases view : d.origin = overview d.receipt.request.owner
  · funext k
    by_cases h : k = d.receipt.request.owner <;> simp [viaThread, applyDecision, view, h]
  · simp [viaThread, view]

theorem overview_refines_thread (jobs : Ledger) (trace : List Decision) :
    trace.foldl applyDecision jobs = (trace.map viaThread).foldl applyDecision jobs := by
  induction trace generalizing jobs with
  | nil => rfl
  | cons d ds ih =>
    simp only [List.map_cons, List.foldl_cons]
    rw [same_decision jobs d]
    exact ih _

def resolved (j : Job) (mark : Option Nat) : Bool :=
  decide (j.stage = .done ∧ mark = some j.request.run)

def setResolved (j : Job) (mark : Option Nat) (seen : Nat) (value : Bool) : Option Nat :=
  if j.stage = .done ∧ seen = j.request.run then
    if value then some seen else none
  else mark

theorem reopen_current (j : Job) (done : j.stage = .done) (mark : Option Nat) :
    resolved j (setResolved j mark j.request.run false) = false := by
  simp [resolved, setResolved, done]

theorem new_run_invalidates_resolution (j : Job) (seen : Nat) (mark : Option Nat)
    (old : seen ≠ j.request.run) (value : Bool) :
    resolved j (some seen) = false ∧ setResolved j mark seen value = mark := by
  simp [resolved, setResolved, old]

def running (jobs : Ledger) (rows : List Key) : Nat :=
  (rows.filter fun k => decide ((jobs k).stage = .running ∨
    (jobs k).stage = .ready ∨ (jobs k).stage = .executing)).length

theorem pending_excluded (jobs : Ledger) (k : Key) (rows : List Key)
    (waiting : (jobs k).stage = .pending) : running jobs (k :: rows) = running jobs rows := by
  simp [running, waiting]

abbrev Origins := Key → List Nat

def attach (origins : Origins) (k : Key) (turn : Nat) : Origins :=
  fun i => if i = k then turn :: origins i else origins i

def rows (origins : Origins) : Key → Prop := fun k => origins k ≠ []

theorem reuse_preserves_rows (origins : Origins) (k : Key) (turn : Nat) (known : rows origins k) :
    rows (attach origins k turn) = rows origins := by
  funext i
  by_cases h : i = k
  · subst i
    unfold rows at known
    simp [rows, attach, known]
  · simp [rows, attach, h]

theorem retained_link (origins : Origins) (k : Key) (old : Nat) (later : List Nat)
    (linked : old ∈ origins k) :
    old ∈ (later.foldl (fun acc turn => attach acc k turn) origins) k := by
  induction later generalizing origins with
  | nil => exact linked
  | cons turn turns ih =>
    simp only [List.foldl_cons]
    apply ih
    simp [attach, linked]

structure Window where
  panel : Panel
  mainDraft : Nat
  drafts : Key → Nat
  jobs : Ledger
  origins : Origins

def navigate (w : Window) (p : Panel) : Window := {w with panel := p}

theorem independent_navigation (w : Window) (p : Panel) (keys : List Key) :
    (navigate w p).jobs = w.jobs ∧ (navigate w p).drafts = w.drafts ∧
    (navigate w p).mainDraft = w.mainDraft ∧ running (navigate w p).jobs keys = running w.jobs keys :=
  ⟨rfl, rfl, rfl, rfl⟩

def steer (w : Window) (k : Key) (run : Nat) : Window :=
  let j := w.jobs k
  if w.panel = .thread k ∧ j.request.run = run ∧
      (j.stage = .running ∨ j.stage = .pending ∨ j.stage = .ready ∨ j.stage = .executing) then
    {w with drafts := fun i => if i = k then 0 else w.drafts i}
  else w

theorem steer_is_local (w : Window) (k other : Key) (run : Nat) (distinct : other ≠ k) :
    (steer w k run).mainDraft = w.mainDraft ∧ (steer w k run).drafts other = w.drafts other ∧
    (steer w k run).jobs = w.jobs ∧ (steer w k run).origins = w.origins := by
  simp only [steer]
  split <;> simp [distinct]

theorem stale_steer (w : Window) (k : Key) (run : Nat) (old : (w.jobs k).request.run ≠ run) :
    steer w k run = w := by
  simp [steer, old]

structure Context where
  revision : Nat → Nat
  shared : Nat → List Nat
  history : Key → List Nat

def load (c : Context) (k : Key) := (c.revision k.project, c.shared k.project, c.history k)

def appendPrivate (c : Context) (k : Key) (message : Nat) : Context :=
  {c with history := fun i => if i = k then message :: c.history i else c.history i}

def publish (c : Context) (project seen note : Nat) : Context :=
  if c.revision project = seen then
    {c with revision := fun p => if p = project then seen + 1 else c.revision p,
            shared := fun p => if p = project then note :: c.shared p else c.shared p}
  else c

theorem private_history_is_local (c : Context) (k other : Key) (message : Nat) (h : k ≠ other) :
    load (appendPrivate c other message) k = load c k := by
  simp [load, appendPrivate, h]

theorem foreign_publication (c : Context) (k : Key) (project seen note : Nat)
    (foreign : k.project ≠ project) : load (publish c project seen note) k = load c k := by
  by_cases h : c.revision project = seen <;> simp [load, publish, foreign, h]

theorem next_turn_sees_publication (c : Context) (k : Key) (note : Nat) :
    load (publish c k.project (c.revision k.project) note) k =
    (c.revision k.project + 1, note :: c.shared k.project, c.history k) := by
  simp [load, publish]

theorem stale_publication (c : Context) (project seen first second : Nat)
    (current : c.revision project = seen) :
    publish (publish c project seen first) project seen second = publish c project seen first := by
  simp [publish, current]

end Journey

namespace Overview

inductive Route where
  | waiting | workspace | propose
  deriving DecidableEq

def route (policy : Option ExecutionPolicy) (draft : Option Bool) (chosen : Bool) : Route :=
  match policy with
  | none => .waiting
  | some p => if refreshDraft p draft chosen then .propose else .workspace

theorem manual_starts_with_suggestions (p : ExecutionPolicy) (draft : Option Bool)
    (chosen : Bool) (h : manualMode p = true) :
    route (some p) draft chosen = .propose := by
  simp [route, refreshDraft, h]

theorem safe_draft_stays_manual (p : ExecutionPolicy) :
    route (some p) (some true) false = .propose := by
  simp [route, passive_read_preserves_manual_draft]

theorem clearing_draft_restores_workspace (p : ExecutionPolicy) (h : manualMode p = false) :
    route (some p) none false = .workspace := by
  simp [route, new_draft_uses_policy, h]

structure Scope where
  worker : Journey.Key
  run : Nat
  binding : Nat
  deriving DecidableEq

inductive Phase where
  | unknown | review | landing | merged
  deriving DecidableEq

structure Pull where
  scope : Scope
  isOpen : Bool
  confirmedMerge : Bool
  draft : Option Bool
  queued : Bool
  approved : Bool
  automatic : Bool
  awaiting : Bool

def phase (current : Scope) (p : Pull) : Phase :=
  if p.scope ≠ current then .unknown
  else if p.confirmedMerge then .merged
  else if !p.isOpen || p.draft != some false then .unknown
  else if p.queued || (p.approved && p.automatic) then .landing
  else if p.awaiting then .review
  else .unknown

theorem other_run_or_binding_is_unknown (k : Scope) (p : Pull) (old : p.scope ≠ k) :
    phase k p = .unknown := by
  simp [phase, old]

theorem landing_requires_queue_or_auto (k : Scope) (p : Pull)
    (h : phase k p = .landing) :
    p.scope = k ∧ p.isOpen = true ∧ p.draft = some false ∧
      (p.queued = true ∨ (p.approved = true ∧ p.automatic = true)) := by
  unfold phase at h
  split at h <;> simp_all
  split at h <;> simp_all
  split at h <;> simp_all
  cases hq : p.queued <;> simp_all
  cases hw : p.awaiting <;> simp_all

def allMerged (k : Scope) (bound : List Pull) : Bool :=
  !bound.isEmpty && bound.all (fun p => phase k p == .merged)

theorem all_bound_current (k : Scope) (bound : List Pull) (h : allMerged k bound = true) :
    bound ≠ [] ∧ ∀ p ∈ bound, p.scope = k ∧ p.confirmedMerge = true := by
  simp [allMerged] at h
  refine ⟨h.1, ?_⟩
  intro p member
  have ok := h.2 p member
  unfold phase at ok
  split at ok <;> simp_all
  split at ok <;> simp_all
  split at ok <;> simp_all
  split at ok <;> simp_all

structure Row where
  key : Scope
  finished : Bool
  bound : List Pull
  days : Nat
  mark : Option (Nat × Bool)

def marked (x : Row) (value : Bool) := decide (x.mark = some (x.key.run, value))
def resolved (x : Row) : Bool :=
  x.finished && (marked x true || decide (x.days ≥ 7) ||
    (allMerged x.key x.bound && !marked x false))

def reopen (x : Row) : Row := { x with days := 0, mark := some (x.key.run, false) }

theorem active_never_resolved (x : Row) (live : x.finished = false) :
    resolved x = false := by
  simp [resolved, live]

theorem reopen_precedes_merge (x : Row) : resolved (reopen x) = false := by
  simp [resolved, reopen, marked]

theorem no_early_resolution (x : Row) (fresh : x.days < 7)
    (user : marked x true = false) (pending : allMerged x.key x.bound = false) :
    resolved x = false := by
  simp [resolved, user, pending, Nat.not_le.mpr fresh]

theorem inactive_week (x : Row) (finished : x.finished = true) (week : 7 ≤ x.days) :
    resolved x = true := by
  simp [resolved, finished, week]

theorem old_mark_ignored (x : Row) (run : Nat) (value : Bool) (old : run ≠ x.key.run) :
    resolved { x with mark := some (run, value) } = resolved { x with mark := none } := by
  simp [resolved, marked, old]

end Overview

namespace Inputs

structure Item where
  project : Nat
  path : Nat
  revision : Nat
  deriving DecidableEq

structure Transfer where
  observed : Item
  nextRevision : Nat
  localUser : Bool
  cancelled : Bool
  expected : List Nat
  written : List Nat

def publish (x : Item) (t : Transfer) : Item :=
  if t.observed = x ∧ t.localUser = true ∧ t.cancelled = false ∧
     t.written = t.expected ∧ t.nextRevision ≠ x.revision then
    { x with revision := t.nextRevision }
  else x

theorem publication (x : Item) (t : Transfer) (changed : publish x t ≠ x) :
    t.observed = x ∧ t.localUser = true ∧ t.cancelled = false ∧
    t.written = t.expected ∧ t.nextRevision ≠ x.revision := by
  unfold publish at changed
  split at changed
  · assumption
  · contradiction

theorem owner_preserved (x : Item) (t : Transfer) :
    (publish x t).project = x.project ∧ (publish x t).path = x.path := by
  unfold publish
  split <;> simp

theorem compare_once (x : Item) (a b : Transfer)
    (same : a.observed = b.observed) (wins : publish x a ≠ x) :
    publish (publish x a) b = publish x a := by
  apply Classical.byContradiction
  intro h
  exact wins ((publication _ _ h).1.symm.trans (same.symm.trans (publication _ _ wins).1))

theorem read_only (x : Item) (t : Transfer) (agent : t.localUser = false) :
    publish x t = x := by
  simp [publish, agent]

theorem cancel (x : Item) (t : Transfer) (aborted : t.cancelled = true) :
    publish x t = x := by
  simp [publish, aborted]

def preview (current requested : Item) (view origin : Nat) : Option Item :=
  if current = requested ∧ view = origin then some current else none

theorem preview_exact (current requested answer : Item) (view origin : Nat)
    (showing : preview current requested view origin = some answer) :
    answer = current ∧ current = requested ∧ view = origin := by
  unfold preview at showing
  split at showing <;> simp_all

end Inputs

namespace Resolution

structure Key where
  project : Nat
  parent : Nat
  thread : Nat
  run : Nat
  deriving DecidableEq

structure Record where
  key : Key
  version : Nat
  resolved : Bool
  deriving DecidableEq

def commit (current : Key) (idle stored : Bool) (old wanted : Record) : Record :=
  if idle = true ∧ stored = true ∧ current = wanted.key ∧ old.version = wanted.version then
    { wanted with version := old.version + 1 }
  else old

theorem commit_scope (k : Key) (i s : Bool) (x y : Record) (h : commit k i s x y ≠ x) :
    i = true ∧ s = true ∧ k = y.key ∧ x.version = y.version ∧
    (commit k i s x y).version = x.version + 1 := by
  unfold commit at *
  split at h <;> simp_all

theorem one_winner (k : Key) (i s : Bool) (x a b : Record)
    (same : a.version = b.version) (accepted : commit k i s x a ≠ x) :
    commit k true true (commit k i s x a) b = commit k i s x a := by
  have proof := commit_scope _ _ _ _ _ accepted
  have changed : (commit k i s x a).version ≠ b.version := by
    rw [proof.2.2.2.2, proof.2.2.2.1, same]
    exact Nat.succ_ne_self b.version
  unfold commit at changed
  simp [commit, changed]

theorem storage_failure (k : Key) (i : Bool) (x y : Record) : commit k i false x y = x := by
  simp [commit]

def receive (current message : Record) : Record :=
  if current.version < message.version then message else current

theorem receive_monotone (x y : Record) : x.version ≤ (receive x y).version := by
  unfold receive
  split
  · exact Nat.le_of_lt (by assumption)
  · exact Nat.le_refl _

theorem reordered (x y : Record) (older : y.version ≤ x.version) :
    receive x y = x := by
  simp [receive, Nat.not_lt.mpr older]

def hidden (k : Key) (x : Record) (idle : Bool) := idle && x.resolved && decide (k = x.key)

theorem later_run (k : Key) (x : Record) (i : Bool) (fresh : k.run ≠ x.key.run) :
    hidden k x i = false := by
  have other : k ≠ x.key := fun eq => fresh (congrArg Key.run eq)
  simp [hidden, other]

end Resolution

namespace Entry

structure Destination where
  project : Nat
  session : Nat
  tab : Nat
  draft : Nat
  deriving DecidableEq

structure Request where
  owner : Destination
  accepted : Bool
  revoked : Bool
  taken : Bool

def leave (r : Request) : Request := { r with revoked := true }

def receive (r : Request) (ok : Bool) : Request := { r with accepted := ok }

def claim (r : Request) (d : Destination) : Request × Bool :=
  if r.accepted = true ∧ r.revoked = false ∧ r.taken = false ∧ r.owner = d then
    ({ r with taken := true }, true)
  else (r, false)

theorem claim_scope (r : Request) (d : Destination) (granted : (claim r d).2 = true) :
    r.accepted = true ∧ r.revoked = false ∧ r.taken = false ∧ r.owner = d := by
  unfold claim at granted
  split at granted
  · assumption
  · contradiction

theorem late_return (r : Request) (ok : Bool) (d : Destination) :
    (claim (receive (leave r) ok) d).2 = false ∧
    (claim (leave (receive r ok)) d).2 = false := by
  simp [claim, receive, leave]

theorem once (r : Request) (d later : Destination) (granted : (claim r d).2 = true) :
    (claim (claim r d).1 later).2 = false := by
  have taken : claim r d = ({ r with taken := true }, true) := by
    unfold claim
    exact ite_eq_left (claim_scope r d granted)
  rw [taken]
  simp [claim]

theorem available (d : Destination) :
    (claim (receive ⟨d, false, false, false⟩ true) d).2 = true := by
  simp [claim, receive]

end Entry

namespace Attention

structure Question where
  owner : Journey.Key
  run : Nat
  request : Nat
  deriving DecidableEq

structure Conversation where
  selected : Journey.Key
  current : Journey.Key → Nat
  pending : Journey.Key → Option Question
  approvals : Journey.Ledger

def answer (s : Conversation) (q : Question) : Conversation :=
  if s.selected = q.owner ∧ s.current q.owner = q.run ∧ s.pending q.owner = some q then
    { s with pending := fun k => if k = q.owner then none else s.pending k }
  else s

theorem answer_scope (s : Conversation) (q : Question) (changed : answer s q ≠ s) :
    s.selected = q.owner ∧ s.current q.owner = q.run ∧ s.pending q.owner = some q := by
  unfold answer at changed
  split at changed
  · assumption
  · contradiction

theorem no_consent (s : Conversation) (q : Question) :
    (answer s q).approvals = s.approvals := by
  unfold answer
  split <;> rfl

theorem sibling (s : Conversation) (q : Question) (other : Journey.Key)
    (distinct : other ≠ q.owner) : (answer s q).pending other = s.pending other := by
  unfold answer
  split <;> simp [distinct]

theorem one_reply (s : Conversation) (q : Question) : answer (answer s q) q = answer s q := by
  by_cases accepted : s.selected = q.owner ∧ s.current q.owner = q.run ∧ s.pending q.owner = some q
  · simp [answer, accepted]
  · simp [answer, accepted]

inductive Mode where
  | important | all | off
  deriving DecidableEq

structure Notice where
  primary : Bool
  viewing : Bool
  live : Bool
  changed : Bool
  ordinaryFinish : Bool
  mode : Mode

def deliver (n : Notice) : Bool :=
  n.primary && !n.viewing && n.live && n.changed &&
    (n.mode == .all || (n.mode == .important && !n.ordinaryFinish))

theorem quiet (n : Notice) (h : deliver n = true) :
    n.primary = true ∧ n.viewing = false ∧ n.live = true ∧ n.changed = true := by
  simp [deliver] at h
  exact ⟨h.1.1.1.1, h.1.1.1.2, h.1.1.2, h.1.2⟩

theorem mute (n : Notice) : deliver { n with mode := .off } = false := by
  simp [deliver]

theorem default_suppresses_finish (n : Notice) :
    deliver { n with mode := .important, ordinaryFinish := true } = false := by
  simp [deliver]

end Attention

namespace ModelChoice

structure Selection where
  model : Nat
  effort : Nat

structure Preference where
  project : Nat
  provider : Nat
  choice : Selection

structure Policy where
  revision : Nat
  defaults : Option Preference
  active : Option Selection

def commit (s : Policy) (expected : Nat) (ok : Bool) (p : Option Preference) : Policy :=
  if expected = s.revision ∧ ok = true then
    { s with revision := s.revision + 1, defaults := p }
  else s

def choose (s : Policy) (project provider : Nat)
    (base : Selection) (pinned : Option Selection) : Selection :=
  match pinned, s.defaults with
  | some fixed, _ => fixed
  | none, some pref =>
    if pref.project = project ∧ pref.provider = provider then pref.choice else base
  | none, none => base

theorem pinned (s : Policy) (project provider : Nat) (base fixed : Selection) :
    choose s project provider base (some fixed) = fixed := by
  simp [choose]

theorem isolated (s : Policy) (project provider : Nat) (base : Selection)
    (pref : Preference) (saved : s.defaults = some pref)
    (different : pref.project ≠ project ∨ pref.provider ≠ provider) :
    choose s project provider base none = base := by
  rcases different with h | h <;> simp [choose, saved, h]

theorem inherit (s : Policy) (base : Selection) (p : Preference) :
    choose (commit s s.revision true (some p)) p.project p.provider base none = p.choice := by
  simp [choose, commit]

theorem reset (s : Policy) (project provider : Nat) (base : Selection) :
    choose (commit s s.revision true none) project provider base none = base := by
  simp [choose, commit]

theorem durable (s : Policy) (expected : Nat) (ok : Bool) (p : Option Preference)
    (h : (commit s expected ok p).revision ≠ s.revision) :
    expected = s.revision ∧ ok = true := by
  unfold commit at h
  split at h
  · assumption
  · exact False.elim (h rfl)

theorem active_unchanged (s : Policy) (expected : Nat) (ok : Bool) (p : Option Preference) :
    (commit s expected ok p).active = s.active := by
  unfold commit
  split <;> rfl

theorem first_writer (s : Policy) (p q : Option Preference) :
    commit (commit s s.revision true p) s.revision true q = commit s s.revision true p := by
  simp [commit]

end ModelChoice

namespace Decision

inductive Mode where
  | off | shadow | active
  deriving DecidableEq

structure Scope where
  project : Nat
  workspace : Nat
  parent : Nat
  run : Nat
  permission : Nat
  revision : Nat
  credential : Nat
  deriving DecidableEq

structure Candidate where
  thread : Nat
  version : Nat
  deriving DecidableEq

structure Dispatch where
  mode : Mode
  automatic : Bool
  live : Bool
  original : Scope
  current : Scope
  offered : List Candidate
  idle : List Candidate

abbrev Eligible (d : Dispatch) (c : Candidate) : Prop :=
  d.mode = .active ∧ d.automatic = true ∧ d.live = true ∧ d.original = d.current ∧
    c ∈ d.offered ∧ c ∈ d.idle

def select (d : Dispatch) (answer : Option Candidate) : Option (Candidate × Nat) :=
  match answer with
  | none => none
  | some c => if Eligible d c then some (c, d.original.permission) else none

theorem admitted (d : Dispatch) (answer : Option Candidate) (c : Candidate) (permission : Nat)
    (h : select d answer = some (c, permission)) :
    answer = some c ∧ Eligible d c ∧ permission = d.current.permission := by
  cases answer with
  | none => contradiction
  | some choice =>
    change (if Eligible d choice then some (choice, d.original.permission) else none) =
      some (c, permission) at h
    split at h
    · rename_i ok
      cases h
      exact ⟨rfl, ok, congrArg Scope.permission ok.2.2.2.1⟩
    · contradiction

theorem passive (d : Dispatch) (answer : Option Candidate) (h : d.mode ≠ .active) :
    select d answer = none := by
  cases answer <;> simp [select, Eligible, h]

theorem manual (d : Dispatch) (answer : Option Candidate) (h : d.automatic = false) :
    select d answer = none := by
  cases answer <;> simp [select, Eligible, h]

theorem available (d : Dispatch) (c : Candidate) (h : Eligible d c) :
    select d (some c) = some (c, d.original.permission) := by
  simp [select, h]

theorem replaced_credential (d : Dispatch) (answer : Option Candidate)
    (h : d.original.credential ≠ d.current.credential) : select d answer = none := by
  have changed : d.original ≠ d.current := fun eq => h (congrArg Scope.credential eq)
  cases answer <;> simp [select, Eligible, changed]

abbrev Turn := Dispatch × Option Candidate

def worker (d : Dispatch) (c : Candidate) : Journey.Key :=
  ⟨d.original.project, d.original.parent, c.thread⟩

def applyTurn (origins : Journey.Origins) (t : Turn) : Journey.Origins :=
  match select t.1 t.2 with
  | none => origins
  | some (c, _) => Journey.attach origins (worker t.1 c) t.1.original.run

theorem same_rows (origins : Journey.Origins) (t : Turn)
    (known : ∀ c ∈ t.1.offered, Journey.rows origins (worker t.1 c)) :
    Journey.rows (applyTurn origins t) = Journey.rows origins := by
  unfold applyTurn
  cases h : select t.1 t.2 with
  | none => rfl
  | some entry =>
    obtain ⟨c, p⟩ := entry
    have ok := (admitted _ _ c p h).2.1
    exact Journey.reuse_preserves_rows origins _ _ (known c ok.2.2.2.2.1)

theorem multiple_turns (origins : Journey.Origins) (turns : List Turn)
    (known : ∀ t ∈ turns, ∀ c ∈ t.1.offered, Journey.rows origins (worker t.1 c)) :
    Journey.rows (turns.foldl applyTurn origins) = Journey.rows origins := by
  induction turns generalizing origins with
  | nil => rfl
  | cons t ts ih =>
    have first := same_rows origins t (known t (by simp))
    have later : ∀ u ∈ ts, ∀ c ∈ u.1.offered, Journey.rows (applyTurn origins t) (worker u.1 c) := by
      rw [first]
      exact fun u member => known u (List.mem_cons_of_mem _ member)
    exact (ih (applyTurn origins t) later).trans first

structure Head where
  project : Nat
  thread : Nat
  pullRequest : Nat
  revision : Nat
  deriving DecidableEq

def Head.budget (h : Head) := (h.project, h.pullRequest, h.revision)

structure Observation where
  head : Head
  event : Nat
  policy : Nat
  watch : Nat
  credential : Nat
  deriving DecidableEq

structure Repair where
  mode : Mode
  scheduled : Bool
  live : Bool
  localBudget : Nat
  grant : Option (Head × Nat)
  original : Observation
  rechecked : Option Observation
  recommend : Bool

abbrev Authorized (r : Repair) : Prop :=
  r.mode = .active ∧ r.scheduled = true ∧ r.live = true ∧ r.localBudget > 0 ∧
    r.grant = some (r.original.head, r.original.credential) ∧
    r.rechecked = some r.original ∧ r.recommend = true

def claim (r : Repair) (log : List Observation) : Option (List Observation) :=
  if Authorized r ∧ r.original.head.budget ∉ log.map (Head.budget ∘ Observation.head)
  then some (r.original :: log) else none

theorem bound (r : Repair) (log stored : List Observation) (h : claim r log = some stored) :
    Authorized r ∧ r.original.head.budget ∉ log.map (Head.budget ∘ Observation.head) ∧ stored = r.original :: log := by
  unfold claim at h
  split at h
  · rename_i ok
    exact ⟨ok.1, ok.2, (Option.some.inj h).symm⟩
  · contradiction

theorem head_once (first next : Repair) (log stored : List Observation)
    (h : claim first log = some stored) (same : next.original.head.budget = first.original.head.budget) :
    claim next stored = none := by
  have saved := (bound first log stored h).2.2
  simp [claim, saved, same]

theorem moved_thread (first next : Repair) (log stored : List Observation) (other : Nat)
    (h : claim first log = some stored)
    (same : next.original.head = { first.original.head with thread := other }) :
    claim next stored = none := by
  apply head_once first next log stored h
  rw [same]
  rfl

theorem watch_only (r : Repair) (log : List Observation) (h : r.grant = none) :
    claim r log = none := by
  simp [claim, Authorized, h]

theorem local_repair (r : Repair) (h : Authorized r) : claim r [] = some [r.original] := by
  simp [claim, h]

end Decision

end Projects
