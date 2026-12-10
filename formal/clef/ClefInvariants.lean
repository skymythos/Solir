namespace SolirClef

inductive PeerTransport where
  | localIPC
  | pairedP2P
  | unpaired
  deriving DecidableEq, Repr

inductive OpTrustTier where
  | trustPairedDevice
  | trustLocalHostOnly
  deriving DecidableEq, Repr

inductive ClefOp where
  | sessionBootstrap
  | sessionCreate
  | sessionSend
  | sessionLoadBlocks
  | projectCreate
  | sandboxGrantPath
  | sandboxRevokePath
  | sandboxSetDiscovery
  | sandboxSetComputerUse
  | toolsScan
  | maasUpsertProvider
  | maasSyncProvider
  | maasUpdateAssignments
  | maasSetProviderEnabled
  | maasDeleteProvider
  | maasSetCliRouting
  | ptyList
  | ptySpawn
  | ptyResize
  | ptyKill
  | ptyStdinWrite
  | browserAction
  deriving DecidableEq, Repr

def isMaasMutationOp : ClefOp → Bool
  | .maasUpsertProvider     => true
  | .maasSyncProvider       => true
  | .maasUpdateAssignments  => true
  | .maasSetProviderEnabled => true
  | .maasDeleteProvider     => true
  | .maasSetCliRouting      => true
  | _                       => false

def opTrustTier : ClefOp → OpTrustTier
  | .sessionBootstrap       => .trustPairedDevice
  | .sessionCreate          => .trustPairedDevice
  | .sessionSend            => .trustPairedDevice
  | .sessionLoadBlocks      => .trustPairedDevice
  | .projectCreate          => .trustPairedDevice
  | .sandboxGrantPath       => .trustLocalHostOnly
  | .sandboxRevokePath      => .trustLocalHostOnly
  | .sandboxSetDiscovery    => .trustLocalHostOnly
  | .sandboxSetComputerUse  => .trustLocalHostOnly
  | .toolsScan              => .trustLocalHostOnly
  | .maasUpsertProvider     => .trustLocalHostOnly
  | .maasSyncProvider       => .trustLocalHostOnly
  | .maasUpdateAssignments  => .trustLocalHostOnly
  | .maasSetProviderEnabled => .trustLocalHostOnly
  | .maasDeleteProvider     => .trustLocalHostOnly
  | .maasSetCliRouting      => .trustLocalHostOnly
  | .ptyList                => .trustPairedDevice
  | .ptySpawn               => .trustLocalHostOnly
  | .ptyResize              => .trustLocalHostOnly
  | .ptyKill                => .trustLocalHostOnly
  | .ptyStdinWrite          => .trustLocalHostOnly
  | .browserAction          => .trustLocalHostOnly

def authorizeOp (peer : PeerTransport) (op : ClefOp) : Bool :=
  match opTrustTier op with
  | .trustPairedDevice =>
      match peer with
      | .localIPC  => true
      | .pairedP2P => true
      | .unpaired  => false
  | .trustLocalHostOnly =>
      match peer with
      | .localIPC  => true
      | .pairedP2P => false
      | .unpaired  => false

inductive HostPath where
  | workspace (path : String)
  | protectedPath (segment : String)
  deriving DecidableEq, Repr

def isProtectedPath : HostPath → Bool
  | .workspace _     => false
  | .protectedPath _ => true

def grantExternalPath (peer : PeerTransport) (grants : List HostPath) (p : HostPath) : List HostPath :=
  if authorizeOp peer .sandboxGrantPath && !isProtectedPath p then
    p :: grants
  else
    grants

theorem paired_device_cannot_grant_path
    (grants : List HostPath)
    (p : HostPath) :
    authorizeOp .pairedP2P .sandboxGrantPath = false ∧
    grantExternalPath .pairedP2P grants p = grants := by
  simp [authorizeOp, opTrustTier, grantExternalPath]

theorem protected_path_never_granted
    (peer : PeerTransport)
    (grants : List HostPath)
    (seg : String) :
    grantExternalPath peer grants (.protectedPath seg) = grants := by
  simp [grantExternalPath, isProtectedPath]

structure MaasConfig where
  providerIds : List String
  routingRevision : Nat
  deriving DecidableEq, Repr

def applyMaasMutation
    (peer : PeerTransport)
    (op : ClefOp)
    (cfg next : MaasConfig) : MaasConfig :=
  if isMaasMutationOp op && authorizeOp peer op then next else cfg

theorem paired_device_cannot_mutate_maas
    (op : ClefOp)
    (cfg next : MaasConfig)
    (hMaas : isMaasMutationOp op = true) :
    authorizeOp .pairedP2P op = false ∧
    applyMaasMutation .pairedP2P op cfg next = cfg := by
  cases op <;> simp [isMaasMutationOp] at hMaas <;>
    simp [authorizeOp, opTrustTier, applyMaasMutation, isMaasMutationOp]

inductive WireFieldClass where
  | metadata
  | secretRefId
  | hasSecretFlag
  | scrubbedText
  | rawSecret
  deriving DecidableEq, Repr

structure ClefRpcField where
  fieldName : String
  fieldClass : WireFieldClass
  hNotRawSecret : fieldClass ≠ .rawSecret

structure ClefRpcEnvelope where
  op : ClefOp
  fields : List ClefRpcField

def rpcFieldsContainSecret : List ClefRpcField → Bool
  | []      => false
  | f :: fs => decide (f.fieldClass = .rawSecret) || rpcFieldsContainSecret fs

theorem no_secret_field_on_clef_rpc
    (env : ClefRpcEnvelope) :
    rpcFieldsContainSecret env.fields = false := by
  induction env.fields with
  | nil => rfl
  | cons f fs ih =>
      unfold rpcFieldsContainSecret
      have hDec : decide (f.fieldClass = .rawSecret) = false :=
        decide_eq_false f.hNotRawSecret
      simp [hDec, ih]

structure SecretCustodyState where
  keychainKeys : List String
  ramSecrets : List String
  diskSecrets : List String
  deriving DecidableEq, Repr

def stdinSecretsSync (st : SecretCustodyState) : SecretCustodyState :=
  { st with ramSecrets := st.keychainKeys }

def daemonRestartSecrets (st : SecretCustodyState) : SecretCustodyState :=
  { st with ramSecrets := [] }

theorem plaintext_secret_never_persisted_on_disk
    (st : SecretCustodyState)
    (hDiskEmpty : st.diskSecrets = []) :
    (stdinSecretsSync st).diskSecrets = [] ∧
    (daemonRestartSecrets st).diskSecrets = [] ∧
    (daemonRestartSecrets st).ramSecrets = [] := by
  simp [stdinSecretsSync, daemonRestartSecrets, hDiskEmpty]

structure DiscoveryPolicy where
  allowPathScan : Bool
  allowAuthCheck : Bool
  deriving DecidableEq, Repr

structure DiscoveryGrant where
  allowPathScan : Bool
  hAllowed : allowPathScan = true

def issueDiscoveryGrant (pol : DiscoveryPolicy) : Option DiscoveryGrant :=
  if h : pol.allowPathScan = true then
    some { allowPathScan := pol.allowPathScan, hAllowed := h }
  else
    none

def scanHostConfigs (pol : DiscoveryPolicy) (hostEntries : List String) : List String :=
  match issueDiscoveryGrant pol with
  | some _ => hostEntries
  | none   => []

theorem discovery_false_never_scans_host
    (pol : DiscoveryPolicy)
    (hostEntries : List String)
    (hDisabled : pol.allowPathScan = false) :
    issueDiscoveryGrant pol = none ∧
    scanHostConfigs pol hostEntries = [] := by
  simp [issueDiscoveryGrant, scanHostConfigs, hDisabled]

structure ComputerUseState where
  policyEnabled : Bool
  hostEndpointActive : Bool
  mcpSessionActive : Bool
  deriving DecidableEq, Repr

def seatbeltAllowsComputerUse (st : ComputerUseState) : Bool :=
  st.policyEnabled && st.hostEndpointActive

def setComputerUse (peer : PeerTransport) (st : ComputerUseState) (enable : Bool) : ComputerUseState :=
  if authorizeOp peer .sandboxSetComputerUse then
    { st with
      policyEnabled := enable
      mcpSessionActive := if enable then st.mcpSessionActive else false }
  else
    st

theorem paired_device_cannot_set_computer_use
    (st : ComputerUseState)
    (enable : Bool) :
    authorizeOp .pairedP2P .sandboxSetComputerUse = false ∧
    setComputerUse .pairedP2P st enable = st := by
  simp [authorizeOp, opTrustTier, setComputerUse]

theorem computer_use_disabled_blocks_seatbelt
    (st : ComputerUseState) :
    seatbeltAllowsComputerUse (setComputerUse .localIPC st false) = false ∧
    (setComputerUse .localIPC st false).mcpSessionActive = false := by
  simp [seatbeltAllowsComputerUse, setComputerUse, authorizeOp, opTrustTier]

structure ServerTopicState where
  epoch : Nat
  seq : Nat
  persistedSessions : Nat
  deriving DecidableEq, Repr

structure ClientTopicCursor where
  epoch : Nat
  seq : Nat
  replayPending : Bool
  bufferedDeltas : List (Nat × Nat)
  deriving DecidableEq, Repr

structure SyncDeltaHeader where
  epoch : Nat
  seq : Nat
  deriving DecidableEq, Repr

def CursorConsistent (srv : ServerTopicState) (cur : ClientTopicCursor) : Prop :=
  cur.epoch ≤ srv.epoch ∧ (cur.epoch = srv.epoch → cur.seq ≤ srv.seq)

def daemonRestart (srv : ServerTopicState) : ServerTopicState :=
  { epoch := srv.epoch + 1
    seq := 0
    persistedSessions := srv.persistedSessions }

def applySyncSnapshot (cur : ClientTopicCursor) (snapEpoch snapSeq : Nat) : ClientTopicCursor :=
  { cur with
    epoch := snapEpoch
    seq := snapSeq
    replayPending := false
    bufferedDeltas := [] }

def receiveLiveDelta (cur : ClientTopicCursor) (delta : SyncDeltaHeader) : ClientTopicCursor :=
  if cur.replayPending then
    { cur with bufferedDeltas := (delta.epoch, delta.seq) :: cur.bufferedDeltas }
  else if delta.epoch ≠ cur.epoch then
    { cur with
      replayPending := true
      bufferedDeltas := (delta.epoch, delta.seq) :: cur.bufferedDeltas }
  else if delta.seq > cur.seq + 1 then
    { cur with
      replayPending := true
      bufferedDeltas := (delta.epoch, delta.seq) :: cur.bufferedDeltas }
  else if delta.seq = cur.seq + 1 then
    { cur with seq := delta.seq }
  else
    cur

theorem epoch_advance_resets_cursor_and_preserves_monotonicity
    (srv : ServerTopicState)
    (cur : ClientTopicCursor)
    (postRestartSeq : Nat)
    (snapSeq : Nat)
    (hConsistent : CursorConsistent srv cur)
    (hSnapBound : snapSeq ≤ postRestartSeq) :
    let srvRestart := daemonRestart srv
    let srvAfter : ServerTopicState := { srvRestart with seq := postRestartSeq }
    let curReset := applySyncSnapshot cur srvAfter.epoch snapSeq
    srvRestart.epoch = srv.epoch + 1 ∧
    srvRestart.seq = 0 ∧
    srvRestart.persistedSessions = srv.persistedSessions ∧
    CursorConsistent srvRestart cur ∧
    CursorConsistent srvAfter curReset ∧
    curReset.epoch = srv.epoch + 1 ∧
    curReset.seq = snapSeq ∧
    curReset.replayPending = false := by
  rcases hConsistent with ⟨hEpLe, _⟩
  refine ⟨rfl, rfl, rfl, ?_, ?_, rfl, rfl, rfl⟩
  · constructor
    · exact Nat.le_succ_of_le hEpLe
    · intro hEq
      have hLt : cur.epoch < srv.epoch + 1 := Nat.lt_succ_of_le hEpLe
      exact absurd hEq (Nat.ne_of_lt hLt)
  · constructor
    · exact Nat.le_refl _
    · intro _
      exact hSnapBound

theorem gap_detection_forces_resync_before_apply
    (cur : ClientTopicCursor)
    (delta : SyncDeltaHeader)
    (hBarrierOff : cur.replayPending = false)
    (hSameEpoch : delta.epoch = cur.epoch)
    (hGap : delta.seq > cur.seq + 1) :
    (receiveLiveDelta cur delta).replayPending = true ∧
    (receiveLiveDelta cur delta).seq = cur.seq ∧
    (receiveLiveDelta cur delta).epoch = cur.epoch := by
  unfold receiveLiveDelta
  simp [hBarrierOff, hSameEpoch, hGap]

theorem replay_barrier_prevents_out_of_order_application
    (cur : ClientTopicCursor)
    (delta : SyncDeltaHeader)
    (hBarrierOn : cur.replayPending = true) :
    (receiveLiveDelta cur delta).seq = cur.seq ∧
    (receiveLiveDelta cur delta).epoch = cur.epoch ∧
    (receiveLiveDelta cur delta).replayPending = true := by
  unfold receiveLiveDelta
  simp [hBarrierOn]

inductive PtyProfile where
  | sandboxed
  | hostShell
  deriving DecidableEq, Repr

structure PtySession where
  sessionId : String
  profile : PtyProfile
  cwd : HostPath
  sandboxAutoAllow : Bool
  deriving DecidableEq, Repr

structure PtyRegistry where
  sandboxedSessions : List PtySession
  hostShellSessions : List PtySession
  hSandboxedOnly : ∀ s ∈ sandboxedSessions, s.profile = .sandboxed
  hHostShellOnly : ∀ s ∈ hostShellSessions, s.profile = .hostShell

def isPtyMutationOp : ClefOp → Bool
  | .ptySpawn      => true
  | .ptyResize     => true
  | .ptyKill       => true
  | .ptyStdinWrite => true
  | _              => false

def sandboxedPtyAllowsPath (p : HostPath) : Bool :=
  !isProtectedPath p

def spawnPty
    (peer : PeerTransport)
    (reg : PtyRegistry)
    (sessionId : String)
    (profile : PtyProfile)
    (cwd : HostPath)
    (autoAllow : Bool) : PtyRegistry :=
  if authorizeOp peer .ptySpawn then
    match profile with
    | .sandboxed =>
        if sandboxedPtyAllowsPath cwd then
          let s : PtySession :=
            { sessionId := sessionId
              profile := .sandboxed
              cwd := cwd
              sandboxAutoAllow := autoAllow }
          { sandboxedSessions := s :: reg.sandboxedSessions
            hostShellSessions := reg.hostShellSessions
            hSandboxedOnly := by
              intro x hx
              cases hx with
              | head => rfl
              | tail _ hTail => exact reg.hSandboxedOnly x hTail
            hHostShellOnly := reg.hHostShellOnly }
        else
          reg
    | .hostShell =>
        let s : PtySession :=
          { sessionId := sessionId
            profile := .hostShell
            cwd := cwd
            sandboxAutoAllow := false }
        { sandboxedSessions := reg.sandboxedSessions
          hostShellSessions := s :: reg.hostShellSessions
          hSandboxedOnly := reg.hSandboxedOnly
          hHostShellOnly := by
            intro x hx
            cases hx with
            | head => rfl
            | tail _ hTail => exact reg.hHostShellOnly x hTail }
  else
    reg

def writePtyStdin
    (peer : PeerTransport)
    (_lane : PtyProfile)
    (payload : String) : Option String :=
  if authorizeOp peer .ptyStdinWrite then some payload else none

def listPtysForPeer (peer : PeerTransport) (reg : PtyRegistry) : List PtySession :=
  match peer with
  | .localIPC  => reg.sandboxedSessions ++ reg.hostShellSessions
  | .pairedP2P => reg.sandboxedSessions
  | .unpaired  => []

def listPtysForAgent (reg : PtyRegistry) : List PtySession :=
  reg.sandboxedSessions

def agentCanReadPty : PtySession → Bool
  | { profile := .sandboxed, .. } => true
  | { profile := .hostShell, .. } => false

def agentCanWritePty : PtySession → Bool
  | { profile := .sandboxed, .. } => true
  | { profile := .hostShell, .. } => false

theorem paired_device_cannot_spawn_or_write_pty
    (op : ClefOp)
    (reg : PtyRegistry)
    (sessionId : String)
    (profile : PtyProfile)
    (cwd : HostPath)
    (autoAllow : Bool)
    (payload : String)
    (hMut : isPtyMutationOp op = true) :
    authorizeOp .pairedP2P op = false ∧
    spawnPty .pairedP2P reg sessionId profile cwd autoAllow = reg ∧
    writePtyStdin .pairedP2P profile payload = none := by
  cases op <;> simp [isPtyMutationOp] at hMut <;>
    simp [authorizeOp, opTrustTier, spawnPty, writePtyStdin]

theorem host_shell_invisible_and_unwritable_to_agent
    (reg : PtyRegistry)
    (s : PtySession)
    (hHost : s.profile = .hostShell) :
    s ∉ listPtysForAgent reg ∧
    agentCanReadPty s = false ∧
    agentCanWritePty s = false := by
  refine ⟨?_, ?_, ?_⟩
  · intro hMem
    have hSand : s.profile = .sandboxed := reg.hSandboxedOnly s hMem
    rw [hHost] at hSand
    cases hSand
  · cases s
    simp only at hHost
    simp [agentCanReadPty, hHost]
  · cases s
    simp only at hHost
    simp [agentCanWritePty, hHost]

theorem paired_device_list_filters_host_shell
    (reg : PtyRegistry)
    (s : PtySession)
    (hMem : s ∈ listPtysForPeer .pairedP2P reg) :
    s.profile ≠ .hostShell ∧ s.profile = .sandboxed := by
  have hSand : s.profile = .sandboxed := reg.hSandboxedOnly s hMem
  refine ⟨?_, hSand⟩
  rw [hSand]
  intro hEq
  cases hEq

theorem sandboxed_pty_blocks_protected_paths
    (peer : PeerTransport)
    (reg : PtyRegistry)
    (sessionId : String)
    (seg : String)
    (autoAllow : Bool) :
    sandboxedPtyAllowsPath (.protectedPath seg) = false ∧
    spawnPty peer reg sessionId .sandboxed (.protectedPath seg) autoAllow = reg := by
  simp [sandboxedPtyAllowsPath, isProtectedPath, spawnPty]

inductive BrowserUrlClass where
  | publicAllowedDomain
  | allowedLocalDevGrant
  | blockedLoopback
  | blockedFileScheme
  | blockedDomain
  deriving DecidableEq, Repr

def isBrowserTargetAllowed : BrowserUrlClass → Bool
  | .publicAllowedDomain  => true
  | .allowedLocalDevGrant => true
  | .blockedLoopback      => false
  | .blockedFileScheme    => false
  | .blockedDomain        => false

structure BrowserAgentActionResult where
  executed : Bool
  deriving DecidableEq, Repr

def executeAgentBrowserAction
    (peer : PeerTransport)
    (agentAuthorized : Bool)
    (target : BrowserUrlClass) : BrowserAgentActionResult :=
  if authorizeOp peer .browserAction && agentAuthorized && isBrowserTargetAllowed target then
    { executed := true }
  else
    { executed := false }

theorem agent_browser_action_requires_auth_and_domain_guard
    (peer : PeerTransport)
    (agentAuthorized : Bool)
    (target : BrowserUrlClass)
    (hExec : (executeAgentBrowserAction peer agentAuthorized target).executed = true) :
    peer = .localIPC ∧
    agentAuthorized = true ∧
    isBrowserTargetAllowed target = true ∧
    target ≠ .blockedLoopback ∧
    target ≠ .blockedFileScheme ∧
    target ≠ .blockedDomain := by
  unfold executeAgentBrowserAction at hExec
  by_cases hCond : (authorizeOp peer .browserAction && agentAuthorized && isBrowserTargetAllowed target) = true
  · simp only [Bool.and_eq_true] at hCond
    rcases hCond with ⟨⟨hAuthOp, hAgent⟩, hTarget⟩
    have hLocal : peer = .localIPC := by
      cases peer <;> simp [authorizeOp, opTrustTier] at hAuthOp ⊢
    refine ⟨hLocal, hAgent, hTarget, ?_, ?_, ?_⟩
    · intro hEq
      rw [hEq] at hTarget
      simp [isBrowserTargetAllowed] at hTarget
    · intro hEq
      rw [hEq] at hTarget
      simp [isBrowserTargetAllowed] at hTarget
    · intro hEq
      rw [hEq] at hTarget
      simp [isBrowserTargetAllowed] at hTarget
  · simp [hCond] at hExec

end SolirClef
