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

end Projects
