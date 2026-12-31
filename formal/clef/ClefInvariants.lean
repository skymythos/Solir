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
  | sessionSearch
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
  | maasSetDecisionPolicy
  | ptyList
  | terminalSources
  | navigationSettings
  | codeNavigation
  | fileViewer
  | ptySpawn
  | ptyResize
  | ptyKill
  | ptyStdinWrite
  | browserAction
  | worktreeList
  | worktreeCreate
  | worktreeDelete
  | sessionMerge
  | connectorStatusGet
  | connectorPairExchange
  | connectorClusterSwitch
  | connectorUnpair
  | connectorDirectoriesSave
  | connectorRemoteRefresh
  | remoteProjectCreate
  | remoteThreadCreate
  | sessionSteer
  | sessionQueueUpsert
  | sessionQueueList
  | sessionSetPinned
  | orchestrationDagGet
  | orchestrationDagDispatch
  | orchestrationGateCreate
  | orchestrationGateResolve
  | coordinationSettings
  | coordinationResolve
  | trustLedgerList
  | trustLedgerSet
  | auditReceiptsList
  | guardianSetPolicy
  | guardianOverride
  | hooksList
  | hooksReload
  | hooksTest
  | automationsRunHistory
  | pluginsList
  | pluginsInstall
  | pluginsUpdate
  | pluginsToggle
  | pluginsRemove
  | pluginsConfigure
  | pluginsTestConnection
  | pluginsReconnect
  | pluginsAction
  | sessionTakeoverLocal
  | pluginsRunAction
  | configImportPreview
  | configImportApply
  | remoteSshList
  | remoteSshUpsert
  | remoteSshDelete
  | remoteSshConnect
  | remoteSshDisconnect
  | attentionAck
  | connectorMaterialsScan
  | connectorMaterialsPush
  | connectorMaterialsExportZip
  | connectorSetBrowserMode
  | updaterCheck
  | updaterStage
  | sandboxImportAuth
  | sandboxCheckAuth
  | sandboxProfileList
  | sandboxProfileUpsert
  | sandboxProfileDelete
  | sandboxProfileSetActive
  | sandboxProfileSetFailover
  | toolsCheckUpdates
  | projectCreateDir
  | projectRenamePath
  | projectDeletePath
  | gitStatus
  | gitStageUnstage
  | gitChangeHunk
  | gitDiscard
  | gitCommit
  | gitBranches
  | gitStash
  | gitLogAndSync
  | projectConfigGet
  | projectConfigRunScript
  | portsList
  | portsKill
  | githubPrStatus
  | githubPrCreate
  | sessionRevert
  | sessionRevise
  | sessionSelectResponse
  | sessionNotes
  | sessionGoal
  | sessionProcesses
  | sessionQueueRecover
  | githubPrReview
  | sessionImportPreview
  | sessionImportApply
  | storageCleanupScan
  | storageCleanupRun
  | toolsDetectHostApps
  deriving DecidableEq, Repr

def isMaasMutationOp : ClefOp → Bool
  | .maasUpsertProvider     => true
  | .maasSyncProvider       => true
  | .maasUpdateAssignments  => true
  | .maasSetProviderEnabled => true
  | .maasDeleteProvider     => true
  | .maasSetCliRouting      => true
  | .maasSetDecisionPolicy  => true
  | _                       => false

def opTrustTier : ClefOp → OpTrustTier
  | .sessionBootstrap       => .trustPairedDevice
  | .sessionCreate          => .trustPairedDevice
  | .sessionSend            => .trustPairedDevice
  | .sessionLoadBlocks      => .trustPairedDevice
  | .sessionSearch          => .trustPairedDevice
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
  | .maasSetDecisionPolicy  => .trustLocalHostOnly
  | .ptyList                => .trustPairedDevice
  | .terminalSources        => .trustLocalHostOnly
  | .navigationSettings     => .trustLocalHostOnly
  | .codeNavigation         => .trustLocalHostOnly
  | .fileViewer             => .trustLocalHostOnly
  | .ptySpawn               => .trustLocalHostOnly
  | .ptyResize              => .trustLocalHostOnly
  | .ptyKill                => .trustLocalHostOnly
  | .ptyStdinWrite          => .trustLocalHostOnly
  | .browserAction          => .trustLocalHostOnly
  | .worktreeList             => .trustPairedDevice
  | .worktreeCreate           => .trustLocalHostOnly
  | .worktreeDelete           => .trustLocalHostOnly
  | .sessionMerge             => .trustLocalHostOnly
  | .connectorStatusGet       => .trustPairedDevice
  | .connectorPairExchange    => .trustLocalHostOnly
  | .connectorClusterSwitch   => .trustPairedDevice
  | .connectorUnpair          => .trustLocalHostOnly
  | .connectorDirectoriesSave => .trustLocalHostOnly
  | .connectorRemoteRefresh   => .trustPairedDevice
  | .remoteProjectCreate      => .trustPairedDevice
  | .remoteThreadCreate       => .trustPairedDevice
  | .sessionSteer             => .trustPairedDevice
  | .sessionQueueUpsert       => .trustPairedDevice
  | .sessionQueueList         => .trustPairedDevice
  | .sessionSetPinned         => .trustPairedDevice
  | .orchestrationDagGet      => .trustPairedDevice
  | .orchestrationDagDispatch => .trustLocalHostOnly
  | .orchestrationGateCreate  => .trustLocalHostOnly
  | .orchestrationGateResolve => .trustLocalHostOnly
  | .coordinationSettings     => .trustLocalHostOnly
  | .coordinationResolve      => .trustLocalHostOnly
  | .trustLedgerList          => .trustPairedDevice
  | .trustLedgerSet           => .trustLocalHostOnly
  | .auditReceiptsList        => .trustPairedDevice
  | .guardianSetPolicy        => .trustLocalHostOnly
  | .guardianOverride         => .trustLocalHostOnly
  | .hooksList                => .trustPairedDevice
  | .hooksReload              => .trustLocalHostOnly
  | .hooksTest                => .trustLocalHostOnly
  | .automationsRunHistory    => .trustPairedDevice
  | .pluginsList              => .trustPairedDevice
  | .pluginsInstall           => .trustLocalHostOnly
  | .pluginsUpdate            => .trustLocalHostOnly
  | .pluginsToggle            => .trustLocalHostOnly
  | .pluginsRemove            => .trustLocalHostOnly
  | .pluginsConfigure         => .trustLocalHostOnly
  | .pluginsTestConnection    => .trustLocalHostOnly
  | .pluginsReconnect         => .trustLocalHostOnly
  | .pluginsAction            => .trustLocalHostOnly
  | .sessionTakeoverLocal     => .trustLocalHostOnly
  | .pluginsRunAction         => .trustLocalHostOnly
  | .configImportPreview      => .trustLocalHostOnly
  | .configImportApply        => .trustLocalHostOnly
  | .remoteSshList            => .trustPairedDevice
  | .remoteSshUpsert          => .trustLocalHostOnly
  | .remoteSshDelete          => .trustLocalHostOnly
  | .remoteSshConnect         => .trustLocalHostOnly
  | .remoteSshDisconnect      => .trustLocalHostOnly
  | .attentionAck                => .trustPairedDevice
  | .connectorMaterialsScan      => .trustLocalHostOnly
  | .connectorMaterialsPush      => .trustLocalHostOnly
  | .connectorMaterialsExportZip => .trustLocalHostOnly
  | .connectorSetBrowserMode     => .trustLocalHostOnly
  | .updaterCheck                => .trustLocalHostOnly
  | .updaterStage              => .trustLocalHostOnly
  | .sandboxImportAuth         => .trustLocalHostOnly
  | .sandboxCheckAuth          => .trustLocalHostOnly
  | .sandboxProfileList        => .trustPairedDevice
  | .sandboxProfileUpsert      => .trustLocalHostOnly
  | .sandboxProfileDelete      => .trustLocalHostOnly
  | .sandboxProfileSetActive   => .trustLocalHostOnly
  | .sandboxProfileSetFailover => .trustLocalHostOnly
  | .toolsCheckUpdates         => .trustLocalHostOnly
  | .projectCreateDir          => .trustLocalHostOnly
  | .projectRenamePath         => .trustLocalHostOnly
  | .projectDeletePath         => .trustLocalHostOnly
  | .gitStatus                 => .trustPairedDevice
  | .gitStageUnstage           => .trustLocalHostOnly
  | .gitChangeHunk             => .trustLocalHostOnly
  | .gitDiscard                => .trustLocalHostOnly
  | .gitCommit                 => .trustLocalHostOnly
  | .gitBranches               => .trustLocalHostOnly
  | .gitStash                  => .trustLocalHostOnly
  | .gitLogAndSync             => .trustLocalHostOnly
  | .projectConfigGet          => .trustPairedDevice
  | .projectConfigRunScript    => .trustLocalHostOnly
  | .portsList                 => .trustPairedDevice
  | .portsKill                 => .trustLocalHostOnly
  | .githubPrStatus            => .trustPairedDevice
  | .githubPrCreate            => .trustLocalHostOnly
  | .sessionRevert             => .trustLocalHostOnly
  | .sessionRevise             => .trustLocalHostOnly
  | .sessionSelectResponse     => .trustLocalHostOnly
  | .sessionNotes              => .trustLocalHostOnly
  | .sessionGoal               => .trustLocalHostOnly
  | .sessionProcesses          => .trustLocalHostOnly
  | .sessionQueueRecover       => .trustLocalHostOnly
  | .githubPrReview            => .trustLocalHostOnly
  | .sessionImportPreview      => .trustLocalHostOnly
  | .sessionImportApply        => .trustLocalHostOnly
  | .storageCleanupScan        => .trustLocalHostOnly
  | .storageCleanupRun         => .trustLocalHostOnly
  | .toolsDetectHostApps       => .trustLocalHostOnly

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
  deriving DecidableEq, Repr

structure ComputerUseObservation where
  available : Bool
  running : Bool
  hasError : Bool
  requiresPermissions : Bool
  accessibilityGranted : Bool
  screenRecordingGranted : Bool

def computerUseHostReady (sample : ComputerUseObservation) : Bool :=
  sample.available && sample.running && (!sample.hasError) &&
    ((!sample.requiresPermissions) || (sample.accessibilityGranted && sample.screenRecordingGranted))

def syncComputerUseEndpoint (st : ComputerUseState) (sample : ComputerUseObservation)
    (pathsValid : Bool) : ComputerUseState :=
  { st with hostEndpointActive := computerUseHostReady sample && pathsValid }

def seatbeltAllowsComputerUse (st : ComputerUseState) : Bool :=
  st.policyEnabled && st.hostEndpointActive

def canAttachComputerUse (st : ComputerUseState) (hasWorkspaceMode : Bool) : Bool :=
  (!hasWorkspaceMode) && seatbeltAllowsComputerUse st

def setComputerUse (peer : PeerTransport) (st : ComputerUseState) (enable : Bool) : ComputerUseState :=
  if authorizeOp peer .sandboxSetComputerUse then
    { st with policyEnabled := enable }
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
    canAttachComputerUse (setComputerUse .localIPC st false) false = false := by
  simp [canAttachComputerUse, seatbeltAllowsComputerUse, setComputerUse, authorizeOp, opTrustTier]

theorem computer_use_host_ready_iff (sample : ComputerUseObservation) :
    computerUseHostReady sample = true ↔
      sample.available = true ∧ sample.running = true ∧ sample.hasError = false ∧
      (sample.requiresPermissions = false ∨
        (sample.accessibilityGranted = true ∧ sample.screenRecordingGranted = true)) := by
  simp only [computerUseHostReady, Bool.and_eq_true, Bool.or_eq_true, Bool.not_eq_true', and_assoc]

theorem computer_use_denial_blocks_new_attachment
    (st : ComputerUseState) (sample : ComputerUseObservation) (pathsValid : Bool)
    (denied : computerUseHostReady sample = false) :
    (syncComputerUseEndpoint st sample pathsValid).hostEndpointActive = false ∧
    canAttachComputerUse (syncComputerUseEndpoint st sample pathsValid) false = false := by
  simp [syncComputerUseEndpoint, canAttachComputerUse, seatbeltAllowsComputerUse, denied]

theorem computer_use_admission_after_sync
    (st : ComputerUseState) (sample : ComputerUseObservation) (pathsValid : Bool) :
    canAttachComputerUse (syncComputerUseEndpoint st sample pathsValid) true = false ∧
    canAttachComputerUse (syncComputerUseEndpoint st sample pathsValid) false =
      (st.policyEnabled && (computerUseHostReady sample && pathsValid)) := by
  simp [syncComputerUseEndpoint, canAttachComputerUse, seatbeltAllowsComputerUse]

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
  linked : Bool := false
  deriving DecidableEq, Repr

structure PtyRegistry where
  sandboxedSessions : List PtySession
  hostShellSessions : List PtySession
  hSandboxedOnly : ∀ s ∈ sandboxedSessions, s.profile = .sandboxed
  hHostShellOnly : ∀ s ∈ hostShellSessions, s.profile = .hostShell

def canSwitchSource (peer : PeerTransport) (localUser verified linked isolated hasInput : Bool) : Bool :=
  authorizeOp peer .terminalSources && localUser && verified && linked && isolated && !hasInput

theorem source_switch_requires_fresh_local_session (peer : PeerTransport)
    (localUser verified linked isolated hasInput : Bool)
    (ok : canSwitchSource peer localUser verified linked isolated hasInput = true) :
    peer = .localIPC ∧ localUser = true ∧ verified = true ∧ linked = true ∧ isolated = true ∧ hasInput = false := by
  cases peer <;> simp_all [canSwitchSource, authorizeOp, opTrustTier, and_assoc]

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
  | .pairedP2P => reg.sandboxedSessions.filter (fun s => !s.linked)
  | .unpaired  => []

def listPtysForAgent (reg : PtyRegistry) : List PtySession :=
  reg.sandboxedSessions.filter (fun s => !s.linked)

def agentCanReadPty (s : PtySession) : Bool :=
  s.profile == .sandboxed && !s.linked

def agentCanWritePty (s : PtySession) : Bool :=
  s.profile == .sandboxed && !s.linked

theorem linked_terminals_are_local_only (reg : PtyRegistry) (s : PtySession) (h : s.linked = true) :
    s ∉ listPtysForPeer .pairedP2P reg ∧ s ∉ listPtysForAgent reg ∧
    agentCanReadPty s = false ∧ agentCanWritePty s = false := by
  simp [listPtysForPeer, listPtysForAgent, agentCanReadPty, agentCanWritePty, h]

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
    have hSand : s.profile = .sandboxed := reg.hSandboxedOnly s (List.mem_filter.mp hMem).1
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
  have hSand : s.profile = .sandboxed := reg.hSandboxedOnly s (List.mem_filter.mp hMem).1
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

inductive WorktreeTargetPath where
  | sandboxedWorktree (projectId : String) (name : String)
  | outsideSandbox (path : String)
  | protectedPath (segment : String)
  deriving DecidableEq, Repr

def isWorktreePathAllowed : WorktreeTargetPath → Bool
  | .sandboxedWorktree _ _ => true
  | .outsideSandbox _      => false
  | .protectedPath _       => false

def isWorktreeMutationOp : ClefOp → Bool
  | .worktreeCreate => true
  | .worktreeDelete => true
  | .sessionMerge => true
  | _               => false

structure WorktreeEntry where
  id : String
  targetPath : WorktreeTargetPath
  hAllowed : isWorktreePathAllowed targetPath = true

def createWorktree
    (peer : PeerTransport)
    (entries : List WorktreeEntry)
    (id : String)
    (targetPath : WorktreeTargetPath) : List WorktreeEntry :=
  if authorizeOp peer .worktreeCreate then
    if hAllowed : isWorktreePathAllowed targetPath = true then
      { id := id, targetPath := targetPath, hAllowed := hAllowed } :: entries
    else
      entries
  else
    entries

def deleteWorktree
    (peer : PeerTransport)
    (entries : List WorktreeEntry)
    (id : String) : List WorktreeEntry :=
  if authorizeOp peer .worktreeDelete then
    entries.filter (fun e => e.id != id)
  else
    entries

theorem paired_device_cannot_mutate_worktree
    (op : ClefOp)
    (entries : List WorktreeEntry)
    (id : String)
    (targetPath : WorktreeTargetPath)
    (hMut : isWorktreeMutationOp op = true) :
    authorizeOp .pairedP2P op = false ∧
    createWorktree .pairedP2P entries id targetPath = entries ∧
    deleteWorktree .pairedP2P entries id = entries := by
  cases op <;> simp [isWorktreeMutationOp] at hMut <;>
    simp [authorizeOp, opTrustTier, createWorktree, deleteWorktree]

theorem worktree_never_targets_protected_path
    (peer : PeerTransport)
    (entries : List WorktreeEntry)
    (id : String)
    (seg : String) :
    isWorktreePathAllowed (.protectedPath seg) = false ∧
    createWorktree peer entries id (.protectedPath seg) = entries ∧
    ∀ e ∈ entries, e.targetPath ≠ .protectedPath seg := by
  refine ⟨rfl, ?_, ?_⟩
  · simp [createWorktree, isWorktreePathAllowed]
  · intro e _ hEq
    have hAllowed := e.hAllowed
    rw [hEq] at hAllowed
    simp [isWorktreePathAllowed] at hAllowed

structure WorkspaceTab where
  id : String
  isPreview : Bool
  pinned : Bool
  openerTabId : Option String
  deriving DecidableEq, Repr

structure LocalPanel where
  tabs : List WorkspaceTab
  activeTabId : Option String
  deriving DecidableEq, Repr

def tabIds (tabs : List WorkspaceTab) : List String :=
  tabs.map (fun t => t.id)

def hasTabId (tabs : List WorkspaceTab) (tabId : String) : Bool :=
  tabs.any (fun t => t.id == tabId)

def findTab (tabs : List WorkspaceTab) (tabId : String) : Option WorkspaceTab :=
  tabs.find? (fun t => t.id == tabId)

def findTabIndex : List WorkspaceTab → String → Nat
  | [], _ => 0
  | t :: ts, tabId =>
      if t.id == tabId then 0 else findTabIndex ts tabId + 1

def fallbackFocusTabId (remaining : List WorkspaceTab) (closingIdx : Nat) : Option String :=
  match remaining with
  | [] => none
  | first :: _ =>
      match remaining[closingIdx]? with
      | some rightNeighbor => some rightNeighbor.id
      | none =>
          match remaining[closingIdx - 1]? with
          | some leftNeighbor => some leftNeighbor.id
          | none => some first.id

def pickOpenerOrFallback
    (tabs : List WorkspaceTab)
    (remaining : List WorkspaceTab)
    (closingId : String) : Option String :=
  match findTab tabs closingId with
  | some closed =>
      match closed.openerTabId with
      | some openerId =>
          if hasTabId remaining openerId then
            some openerId
          else
            fallbackFocusTabId remaining (findTabIndex tabs closingId)
      | none =>
          fallbackFocusTabId remaining (findTabIndex tabs closingId)
  | none =>
      fallbackFocusTabId remaining (findTabIndex tabs closingId)

def resolveCloseFocus
    (tabs : List WorkspaceTab)
    (activeTabId : Option String)
    (closingId : String) : Option String :=
  let remaining := tabs.filter (fun t => t.id != closingId)
  match remaining with
  | [] => none
  | _ :: _ =>
      match activeTabId with
      | some curId =>
          if curId != closingId && hasTabId remaining curId then
            some curId
          else
            pickOpenerOrFallback tabs remaining closingId
      | none =>
          pickOpenerOrFallback tabs remaining closingId

def closeWorkspaceTab (st : LocalPanel) (closingId : String) : LocalPanel :=
  { tabs := st.tabs.filter (fun t => t.id != closingId)
    activeTabId := resolveCloseFocus st.tabs st.activeTabId closingId }

def promotePreviewTab (st : LocalPanel) (targetId : String) : LocalPanel :=
  { st with
    tabs := st.tabs.map (fun t =>
      if t.id == targetId then { t with isPreview := false } else t) }

theorem hasTabId_iff (tabs : List WorkspaceTab) (tabId : String) :
    hasTabId tabs tabId = true ↔ ∃ t ∈ tabs, t.id = tabId := by
  simp [hasTabId]

theorem fallbackFocusTabId_nonempty
    (first : WorkspaceTab)
    (rest : List WorkspaceTab)
    (idx : Nat) :
    fallbackFocusTabId (first :: rest) idx ≠ none ∧
    ∀ id, fallbackFocusTabId (first :: rest) idx = some id →
      ∃ t ∈ (first :: rest), t.id = id := by
  unfold fallbackFocusTabId
  cases hRight : (first :: rest)[idx]? with
  | some r =>
      refine ⟨by simp, ?_⟩
      intro id hEq
      cases hEq
      exact ⟨r, List.mem_of_getElem? hRight, rfl⟩
  | none =>
      cases hLeft : (first :: rest)[idx - 1]? with
      | some l =>
          refine ⟨by simp, ?_⟩
          intro id hEq
          cases hEq
          exact ⟨l, List.mem_of_getElem? hLeft, rfl⟩
      | none =>
          refine ⟨by simp, ?_⟩
          intro id hEq
          cases hEq
          exact ⟨first, List.mem_cons_self, rfl⟩

theorem pickOpenerOrFallback_nonempty
    (tabs : List WorkspaceTab)
    (first : WorkspaceTab)
    (rest : List WorkspaceTab)
    (closingId : String) :
    pickOpenerOrFallback tabs (first :: rest) closingId ≠ none ∧
    ∀ id, pickOpenerOrFallback tabs (first :: rest) closingId = some id →
      ∃ t ∈ (first :: rest), t.id = id := by
  unfold pickOpenerOrFallback
  cases hFind : findTab tabs closingId with
  | none =>
      exact fallbackFocusTabId_nonempty first rest (findTabIndex tabs closingId)
  | some closed =>
      dsimp only
      cases hOp : closed.openerTabId with
      | none =>
          exact fallbackFocusTabId_nonempty first rest (findTabIndex tabs closingId)
      | some openerId =>
          dsimp only
          by_cases hHas : hasTabId (first :: rest) openerId = true
          · simp only [hHas, ↓reduceIte]
            refine ⟨by simp, ?_⟩
            intro id hEq
            cases hEq
            exact (hasTabId_iff (first :: rest) openerId).mp hHas
          · simp only [hHas, Bool.false_eq_true, ↓reduceIte]
            exact fallbackFocusTabId_nonempty first rest (findTabIndex tabs closingId)

theorem opener_tree_close_focus_valid
    (st : LocalPanel)
    (closingId : String) :
    let res := closeWorkspaceTab st closingId
    (res.activeTabId = none ↔ res.tabs = []) ∧
    (∀ id, res.activeTabId = some id → ∃ t ∈ res.tabs, t.id = id) ∧
    (∀ closed openerId,
      st.activeTabId = some closingId →
      findTab st.tabs closingId = some closed →
      closed.openerTabId = some openerId →
      (∃ t ∈ res.tabs, t.id = openerId) →
      res.activeTabId = some openerId) ∧
    res.activeTabId ≠ some closingId := by
  dsimp only [closeWorkspaceTab]
  have hMemValid :
      ∀ id, resolveCloseFocus st.tabs st.activeTabId closingId = some id →
        ∃ t ∈ st.tabs.filter (fun t => t.id != closingId), t.id = id := by
    intro id hEq
    unfold resolveCloseFocus at hEq
    cases hRem : st.tabs.filter (fun t => t.id != closingId) with
    | nil =>
        simp [hRem] at hEq
    | cons first rest =>
        simp only [hRem] at hEq
        cases hAct : st.activeTabId with
        | none =>
            simp only [hAct] at hEq
            exact (pickOpenerOrFallback_nonempty st.tabs first rest closingId).2 id hEq
        | some curId =>
            simp only [hAct] at hEq
            by_cases hKeep : (curId != closingId && hasTabId (first :: rest) curId) = true
            · simp only [hKeep, ↓reduceIte] at hEq
              cases hEq
              simp only [Bool.and_eq_true] at hKeep
              exact (hasTabId_iff (first :: rest) id).mp hKeep.2
            · simp only [hKeep, Bool.false_eq_true, ↓reduceIte] at hEq
              exact (pickOpenerOrFallback_nonempty st.tabs first rest closingId).2 id hEq
  refine ⟨?_, hMemValid, ?_, ?_⟩
  · constructor
    · intro hNone
      unfold resolveCloseFocus at hNone
      cases hRem : st.tabs.filter (fun t => t.id != closingId) with
      | nil => rfl
      | cons first rest =>
          simp only [hRem] at hNone
          cases hAct : st.activeTabId with
          | none =>
              simp only [hAct] at hNone
              exact absurd hNone (pickOpenerOrFallback_nonempty st.tabs first rest closingId).1
          | some curId =>
              simp only [hAct] at hNone
              by_cases hKeep : (curId != closingId && hasTabId (first :: rest) curId) = true
              · simp [hKeep] at hNone
              · simp only [hKeep, Bool.false_eq_true, ↓reduceIte] at hNone
                exact absurd hNone (pickOpenerOrFallback_nonempty st.tabs first rest closingId).1
    · intro hEmpty
      unfold resolveCloseFocus
      simp [hEmpty]
  · intro closed openerId hAct hFind hOpener hPresent
    unfold resolveCloseFocus
    cases hRem : st.tabs.filter (fun t => t.id != closingId) with
    | nil =>
        rcases hPresent with ⟨t, ht, _⟩
        rw [hRem] at ht
        cases ht
    | cons first rest =>
        simp only [hAct]
        have hNotKeep : (closingId != closingId && hasTabId (first :: rest) closingId) = false := by
          simp
        simp only [hNotKeep, Bool.false_eq_true, ↓reduceIte]
        unfold pickOpenerOrFallback
        simp only [hFind, hOpener]
        rw [hRem] at hPresent
        have hHas : hasTabId (first :: rest) openerId = true :=
          (hasTabId_iff (first :: rest) openerId).mpr hPresent
        simp [hHas]
  · intro hClosing
    rcases hMemValid closingId hClosing with ⟨t, htMem, htId⟩
    have hFilter := (List.mem_filter.mp htMem).2
    simp [htId] at hFilter

theorem preview_tab_promotion_preserves_order
    (st : LocalPanel)
    (targetId : String) :
    let res := promotePreviewTab st targetId
    tabIds res.tabs = tabIds st.tabs ∧
    res.tabs.length = st.tabs.length ∧
    res.activeTabId = st.activeTabId ∧
    ∀ t ∈ res.tabs, t.id = targetId → t.isPreview = false := by
  dsimp only [promotePreviewTab]
  refine ⟨?_, ?_, rfl, ?_⟩
  · unfold tabIds
    rw [List.map_map]
    apply List.map_congr_left
    intro t _
    simp only [Function.comp_apply]
    split <;> rfl
  · exact List.length_map _
  · intro t htMem htId
    rcases List.mem_map.mp htMem with ⟨orig, _, hOrig⟩
    by_cases hMatch : (orig.id == targetId) = true
    · simp only [hMatch, ↓reduceIte] at hOrig
      rw [← hOrig]
    · simp only [hMatch, Bool.false_eq_true, ↓reduceIte] at hOrig
      rw [hOrig] at hMatch
      simp [htId] at hMatch

theorem preview_tab_promotion_preserves_pins
    (st : LocalPanel)
    (targetId : String) :
    (promotePreviewTab st targetId).tabs.map WorkspaceTab.pinned = st.tabs.map WorkspaceTab.pinned := by
  dsimp only [promotePreviewTab]
  rw [List.map_map]
  apply List.map_congr_left
  intro t _
  simp only [Function.comp_apply]
  split <;> rfl

def isConnectorCustodyMutationOp : ClefOp → Bool
  | .connectorPairExchange        => true
  | .connectorUnpair              => true
  | .connectorDirectoriesSave     => true
  | .connectorMaterialsScan       => true
  | .connectorMaterialsPush       => true
  | .connectorMaterialsExportZip  => true
  | .connectorSetBrowserMode      => true
  | _                             => false

theorem paired_device_cannot_mutate_connector_custody
    (op : ClefOp)
    (hConn : isConnectorCustodyMutationOp op = true) :
    authorizeOp .pairedP2P op = false ∧ authorizeOp .unpaired op = false := by
  cases op <;> simp [isConnectorCustodyMutationOp] at hConn <;>
    simp [authorizeOp, opTrustTier]

def isGovernanceOrDagMutationOp : ClefOp → Bool
  | .orchestrationDagDispatch => true
  | .orchestrationGateCreate  => true
  | .orchestrationGateResolve => true
  | .coordinationSettings     => true
  | .coordinationResolve      => true
  | .trustLedgerSet           => true
  | .guardianSetPolicy        => true
  | .guardianOverride         => true
  | _                         => false

theorem coordination_requires_local_ipc (peer : PeerTransport) :
    (authorizeOp peer .coordinationSettings = true ↔ peer = .localIPC) ∧
    (authorizeOp peer .coordinationResolve = true ↔ peer = .localIPC) := by
  cases peer <;> simp [authorizeOp, opTrustTier]

theorem paired_device_cannot_mutate_governance_or_dag
    (op : ClefOp)
    (hMut : isGovernanceOrDagMutationOp op = true) :
    authorizeOp .pairedP2P op = false := by
  cases op <;> simp [isGovernanceOrDagMutationOp] at hMut <;>
    simp [authorizeOp, opTrustTier]

inductive GuardianActionKind where
  | workspaceRead
  | workspaceWrite
  | protectedPath
  | networkEgress
  | destructiveShell
  | ptyWriteStdin
  | hookExec
  | pluginUpdate
  deriving DecidableEq, Repr

inductive GuardianDecision where
  | allowLowRisk
  | escalateHuman
  | deny
  deriving DecidableEq, Repr

structure GuardianPolicy where
  enabled : Bool
  allowLowRiskReads : Bool
  allowLowRiskWrites : Bool
  deriving DecidableEq, Repr

def isKernelRedline : GuardianActionKind → Bool
  | .workspaceRead    => false
  | .workspaceWrite   => false
  | .protectedPath    => true
  | .networkEgress    => true
  | .destructiveShell => true
  | .ptyWriteStdin    => true
  | .hookExec         => true
  | .pluginUpdate     => true

def evaluateGuardian
    (peer : PeerTransport)
    (pol : GuardianPolicy)
    (kind : GuardianActionKind) : GuardianDecision :=
  if isKernelRedline kind || peer != .localIPC then
    .escalateHuman
  else if !pol.enabled then
    .escalateHuman
  else
    match kind with
    | .workspaceRead  => if pol.allowLowRiskReads then .allowLowRisk else .escalateHuman
    | .workspaceWrite => if pol.allowLowRiskWrites then .allowLowRisk else .escalateHuman
    | _               => .escalateHuman

theorem guardian_cannot_bypass_kernel_redline
    (peer : PeerTransport)
    (pol : GuardianPolicy)
    (kind : GuardianActionKind)
    (hRedline : isKernelRedline kind = true) :
    evaluateGuardian peer pol kind = .escalateHuman ∧
    evaluateGuardian peer pol kind ≠ .allowLowRisk := by
  unfold evaluateGuardian
  simp [hRedline]

inductive HookTrustStatus where
  | untrusted
  | trusted
  | modified
  | revoked
  deriving DecidableEq, Repr

structure HookLedgerRecord where
  trustedSha : Option String
  revoked : Bool
  deriving DecidableEq, Repr

def evaluateHookTrust (rec : HookLedgerRecord) (currentSha : String) : HookTrustStatus :=
  if rec.revoked then
    .revoked
  else
    match rec.trustedSha with
    | none     => .untrusted
    | some sha => if sha == currentSha then .trusted else .modified

def executeLifecycleHook (rec : HookLedgerRecord) (currentSha : String) : Bool :=
  evaluateHookTrust rec currentSha == .trusted

theorem untrusted_hook_hash_never_executes
    (rec : HookLedgerRecord)
    (currentSha : String)
    (hNotTrusted : evaluateHookTrust rec currentSha ≠ .trusted) :
    executeLifecycleHook rec currentSha = false := by
  unfold executeLifecycleHook
  exact beq_false_of_ne hNotTrusted

theorem modified_hook_hash_never_executes
    (savedSha currentSha : String)
    (hDiff : savedSha ≠ currentSha) :
    executeLifecycleHook { trustedSha := some savedSha, revoked := false } currentSha = false := by
  unfold executeLifecycleHook evaluateHookTrust
  have hBeq : (savedSha == currentSha) = false := beq_false_of_ne hDiff
  simp [hBeq]

inductive RelayEnvValue where
  | relayURL
  | leaseToken
  | rawUpstreamSecret
  deriving DecidableEq, Repr

structure RelayEnvVar where
  name : String
  valueKind : RelayEnvValue
  hNotRawSecret : valueKind ≠ .rawUpstreamSecret

def relayEnvContainsRawSecret : List RelayEnvVar → Bool
  | []      => false
  | v :: vs => decide (v.valueKind = .rawUpstreamSecret) || relayEnvContainsRawSecret vs

theorem agent_env_never_receives_raw_relay_secret
    (env : List RelayEnvVar) :
    relayEnvContainsRawSecret env = false := by
  induction env with
  | nil => rfl
  | cons v vs ih =>
      unfold relayEnvContainsRawSecret
      have hDec : decide (v.valueKind = .rawUpstreamSecret) = false :=
        decide_eq_false v.hNotRawSecret
      simp [hDec, ih]

def updateGrowsCapabilities (prevCaps nextCaps : List String) : Bool :=
  nextCaps.any (fun c => !prevCaps.contains c)

def canAutoApplyPluginUpdate (prevCaps nextCaps : List String) : Bool :=
  !updateGrowsCapabilities prevCaps nextCaps

theorem plugin_update_access_growth_blocks_auto_apply
    (prevCaps nextCaps : List String)
    (c : String)
    (hMem : c ∈ nextCaps)
    (hNew : prevCaps.contains c = false) :
    updateGrowsCapabilities prevCaps nextCaps = true ∧
    canAutoApplyPluginUpdate prevCaps nextCaps = false := by
  have hAny : updateGrowsCapabilities prevCaps nextCaps = true := by
    unfold updateGrowsCapabilities
    rw [List.any_eq_true]
    exact ⟨c, hMem, by rw [hNew]; rfl⟩
  exact ⟨hAny, by simp [canAutoApplyPluginUpdate, hAny]⟩

def agentWritePtyGated
    (sess : PtySession)
    (policyAllowed : Bool)
    (payload : String) : Option String :=
  if agentCanWritePty sess && policyAllowed then some payload else none

theorem agent_pty_write_requires_policy_gate
    (sess : PtySession)
    (policyAllowed : Bool)
    (payload : String)
    (out : String)
    (hWrite : agentWritePtyGated sess policyAllowed payload = some out) :
    sess.profile = .sandboxed ∧ policyAllowed = true := by
  unfold agentWritePtyGated at hWrite
  by_cases hCond : (agentCanWritePty sess && policyAllowed) = true
  · simp only [Bool.and_eq_true] at hCond
    rcases hCond with ⟨hCan, hPol⟩
    cases sess with
    | mk sid prof cwd auto linked =>
        cases prof with
        | sandboxed => exact ⟨rfl, hPol⟩
        | hostShell => simp [agentCanWritePty] at hCan
  · simp [hCond] at hWrite

structure DagTaskDispatchInput where
  depsCompleted : Bool
  gateApproved : Bool
  worktreeDrifted : Bool
  allowStaleBase : Bool
  deriving DecidableEq, Repr

def canDispatchDagTask (peer : PeerTransport) (t : DagTaskDispatchInput) : Bool :=
  authorizeOp peer .orchestrationDagDispatch &&
  t.depsCompleted &&
  t.gateApproved &&
  (!t.worktreeDrifted || t.allowStaleBase)

theorem dag_dispatch_blocked_by_unmet_deps_or_gate
    (peer : PeerTransport)
    (t : DagTaskDispatchInput)
    (hOk : canDispatchDagTask peer t = true) :
    peer = .localIPC ∧
    t.depsCompleted = true ∧
    t.gateApproved = true ∧
    (t.worktreeDrifted = false ∨ t.allowStaleBase = true) := by
  unfold canDispatchDagTask at hOk
  simp only [Bool.and_eq_true, Bool.or_eq_true, Bool.not_eq_true'] at hOk
  rcases hOk with ⟨⟨⟨hAuth, hDeps⟩, hGate⟩, hBase⟩
  have hLocal : peer = .localIPC := by
    cases peer <;> simp [authorizeOp, opTrustTier] at hAuth ⊢
  exact ⟨hLocal, hDeps, hGate, hBase⟩

def isExtensibilityMutationOp : ClefOp → Bool
  | .hooksReload         => true
  | .hooksTest           => true
  | .pluginsInstall        => true
  | .pluginsUpdate         => true
  | .pluginsToggle         => true
  | .pluginsRemove         => true
  | .pluginsConfigure      => true
  | .pluginsTestConnection => true
  | .pluginsReconnect      => true
  | .pluginsAction         => true
  | .pluginsRunAction      => true
  | .configImportPreview   => true
  | .configImportApply   => true
  | _                    => false

theorem paired_device_cannot_mutate_extensibility
    (op : ClefOp)
    (hExt : isExtensibilityMutationOp op = true) :
    authorizeOp .pairedP2P op = false := by
  cases op <;> simp [isExtensibilityMutationOp, authorizeOp, opTrustTier] at hExt ⊢

theorem paired_device_cannot_run_plugin_action :
    authorizeOp .pairedP2P .pluginsRunAction = false ∧
    authorizeOp .unpaired .pluginsRunAction = false ∧
    authorizeOp .localIPC .pluginsRunAction = true := by
  simp [authorizeOp, opTrustTier]

structure PluginDualSignatureInput where
  ed25519Valid : Bool
  mldsa87PubKeyNonZero : Bool
  mldsa87SigValid : Bool
  consentFingerprintValid : Bool
  deriving DecidableEq, Repr

def verifyPluginBundle (peer : PeerTransport) (sig : PluginDualSignatureInput) : Bool :=
  authorizeOp peer .pluginsInstall &&
  sig.ed25519Valid &&
  sig.mldsa87PubKeyNonZero &&
  sig.mldsa87SigValid &&
  sig.consentFingerprintValid

theorem plugin_mldsa87_verification_mandatory
    (peer : PeerTransport)
    (sig : PluginDualSignatureInput)
    (hVerified : verifyPluginBundle peer sig = true) :
    peer = .localIPC ∧
    sig.ed25519Valid = true ∧
    sig.mldsa87PubKeyNonZero = true ∧
    sig.mldsa87SigValid = true ∧
    sig.consentFingerprintValid = true := by
  unfold verifyPluginBundle at hVerified
  simp only [Bool.and_eq_true] at hVerified
  rcases hVerified with ⟨⟨⟨⟨hAuth, hEd⟩, hPub⟩, hMl⟩, hConsent⟩
  have hLocal : peer = .localIPC := by
    cases peer <;> simp [authorizeOp, opTrustTier] at hAuth ⊢
  exact ⟨hLocal, hEd, hPub, hMl, hConsent⟩

def isRemoteSshMutationOp : ClefOp → Bool
  | .remoteSshUpsert     => true
  | .remoteSshDelete     => true
  | .remoteSshConnect    => true
  | .remoteSshDisconnect => true
  | _                    => false

theorem paired_device_cannot_mutate_remote_ssh
    (op : ClefOp)
    (hSsh : isRemoteSshMutationOp op = true) :
    authorizeOp .pairedP2P op = false := by
  cases op <;> simp [isRemoteSshMutationOp, authorizeOp, opTrustTier] at hSsh ⊢

def isImOrUpdaterOp : ClefOp → Bool
  | .pluginsConfigure      => true
  | .pluginsTestConnection => true
  | .pluginsReconnect      => true
  | .pluginsAction         => true
  | .updaterCheck    => true
  | .updaterStage    => true
  | _                => false

theorem paired_device_cannot_invoke_im_or_updater
    (op : ClefOp)
    (hOp : isImOrUpdaterOp op = true) :
    authorizeOp .pairedP2P op = false ∧ authorizeOp .unpaired op = false := by
  cases op <;> simp [isImOrUpdaterOp] at hOp <;>
    simp [authorizeOp, opTrustTier]

inductive ApprovalRiskLevel where
  | low
  | medium
  | high
  | critical
  deriving DecidableEq, Repr

inductive ImCallbackDecision where
  | approve
  | reject
  deriving DecidableEq, Repr

inductive ImApprovalOutcome where
  | approved
  | rejected
  | escalatedToLocalHost
  deriving DecidableEq, Repr

structure ImChannelConfig where
  enabled : Bool
  allowNonRedlineApproval : Bool
  signatureVerified : Bool
  deriving DecidableEq, Repr

def isRedlineRisk : ApprovalRiskLevel → Bool
  | .low      => false
  | .medium   => false
  | .high     => true
  | .critical => true

def evaluateImApprovalCallback
    (cfg : ImChannelConfig)
    (risk : ApprovalRiskLevel)
    (decision : ImCallbackDecision) : ImApprovalOutcome :=
  if !cfg.enabled || !cfg.signatureVerified then
    .escalatedToLocalHost
  else
    match decision with
    | .reject => .rejected
    | .approve =>
        if isRedlineRisk risk || !cfg.allowNonRedlineApproval then
          .escalatedToLocalHost
        else
          .approved

theorem im_callback_never_bypasses_redline
    (cfg : ImChannelConfig)
    (risk : ApprovalRiskLevel)
    (decision : ImCallbackDecision)
    (hRedline : risk = .high ∨ risk = .critical) :
    evaluateImApprovalCallback cfg risk decision ≠ .approved := by
  rcases hRedline with rfl | rfl <;>
    cases cfg with
    | mk enabled allowNonRedline sigOk =>
        cases enabled <;> cases allowNonRedline <;> cases sigOk <;> cases decision <;>
          simp [evaluateImApprovalCallback, isRedlineRisk]

def isSandboxProfileMutationOrUpdateCheckOp : ClefOp → Bool
  | .sandboxImportAuth         => true
  | .sandboxCheckAuth          => true
  | .sandboxProfileUpsert      => true
  | .sandboxProfileDelete      => true
  | .sandboxProfileSetActive   => true
  | .sandboxProfileSetFailover => true
  | .toolsCheckUpdates         => true
  | _                          => false

theorem paired_device_cannot_mutate_sandbox_profiles_or_check_updates
    (op : ClefOp)
    (hOp : isSandboxProfileMutationOrUpdateCheckOp op = true) :
    authorizeOp .pairedP2P op = false ∧ authorizeOp .unpaired op = false := by
  cases op <;> simp [isSandboxProfileMutationOrUpdateCheckOp] at hOp <;>
    simp [authorizeOp, opTrustTier]

structure SandboxProfileState where
  id : String
  cooldownUntilUnix : Nat
  authenticated : Bool
  deriving DecidableEq, Repr

def isHealthyBackupProfile (excludeId : String) (nowUnix : Nat) (p : SandboxProfileState) : Bool :=
  (p.id != excludeId) && decide (p.cooldownUntilUnix ≤ nowUnix) && p.authenticated

def selectNextHealthyProfile
    (profiles : List SandboxProfileState)
    (excludeId : String)
    (nowUnix : Nat) : Option SandboxProfileState :=
  profiles.find? (isHealthyBackupProfile excludeId nowUnix)

structure FailoverTurnState where
  activeProfileId : String
  adapterHandleLive : Bool
  autoSwitchEnabled : Bool
  deriving DecidableEq, Repr

structure FailoverResult where
  nextProfileId : String
  switched : Bool
  previousHandleDropped : Bool
  deriving DecidableEq, Repr

def handleRateLimitFailover
    (st : FailoverTurnState)
    (profiles : List SandboxProfileState)
    (nowUnix : Nat) : FailoverResult :=
  if !st.autoSwitchEnabled then
    { nextProfileId := st.activeProfileId
      switched := false
      previousHandleDropped := false }
  else
    match selectNextHealthyProfile profiles st.activeProfileId nowUnix with
    | some next =>
        { nextProfileId := next.id
          switched := true
          previousHandleDropped := true }
    | none =>
        { nextProfileId := st.activeProfileId
          switched := false
          previousHandleDropped := false }

theorem find_some_mem_and_pred
    {α : Type}
    (p : α → Bool)
    (xs : List α)
    (x : α)
    (h : xs.find? p = some x) :
    x ∈ xs ∧ p x = true := by
  induction xs with
  | nil => simp at h
  | cons hd tl ih =>
      unfold List.find? at h
      cases hPred : p hd with
      | true =>
          simp [hPred] at h
          subst h
          exact ⟨List.mem_cons_self, hPred⟩
      | false =>
          simp [hPred] at h
          rcases ih h with ⟨hMem, hPx⟩
          exact ⟨List.mem_cons_of_mem hd hMem, hPx⟩

theorem rate_limit_failover_preserves_profile_isolation
    (st : FailoverTurnState)
    (profiles : List SandboxProfileState)
    (nowUnix : Nat)
    (hSwitched : (handleRateLimitFailover st profiles nowUnix).switched = true) :
    st.autoSwitchEnabled = true ∧
    (handleRateLimitFailover st profiles nowUnix).previousHandleDropped = true ∧
    (handleRateLimitFailover st profiles nowUnix).nextProfileId ≠ st.activeProfileId ∧
    ∃ next ∈ profiles,
      next.id = (handleRateLimitFailover st profiles nowUnix).nextProfileId ∧
      next.cooldownUntilUnix ≤ nowUnix ∧
      next.authenticated = true := by
  cases hAuto : st.autoSwitchEnabled with
  | false =>
      simp [handleRateLimitFailover, hAuto] at hSwitched
  | true =>
      cases hFind : selectNextHealthyProfile profiles st.activeProfileId nowUnix with
      | none =>
          simp [handleRateLimitFailover, hAuto, hFind] at hSwitched
      | some next =>
          have hProp := find_some_mem_and_pred (isHealthyBackupProfile st.activeProfileId nowUnix) profiles next hFind
          rcases hProp with ⟨hMem, hHealthy⟩
          unfold isHealthyBackupProfile at hHealthy
          simp only [Bool.and_eq_true, bne_iff_ne, decide_eq_true_eq] at hHealthy
          rcases hHealthy with ⟨⟨hDistinct, hCool⟩, hAuth⟩
          refine ⟨rfl, ?_, ?_, next, hMem, ?_, hCool, hAuth⟩
          · simp [handleRateLimitFailover, hAuto, hFind]
          · simpa [handleRateLimitFailover, hAuto, hFind] using hDistinct
          · simp [handleRateLimitFailover, hAuto, hFind]

def isWorkspaceGitPortsPrMutationOp : ClefOp → Bool
  | .projectCreateDir       => true
  | .projectRenamePath      => true
  | .projectDeletePath      => true
  | .gitStageUnstage        => true
  | .gitChangeHunk          => true
  | .gitDiscard             => true
  | .gitCommit              => true
  | .gitBranches            => true
  | .gitStash               => true
  | .gitLogAndSync          => true
  | .projectConfigRunScript => true
  | .portsKill              => true
  | .githubPrCreate         => true
  | .githubPrReview         => true
  | _                       => false

theorem paired_device_cannot_mutate_workspace_git_ports_pr
    (op : ClefOp)
    (hOp : isWorkspaceGitPortsPrMutationOp op = true) :
    authorizeOp .pairedP2P op = false ∧ authorizeOp .unpaired op = false := by
  cases op <;> simp [isWorkspaceGitPortsPrMutationOp] at hOp <;>
    simp [authorizeOp, opTrustTier]

def canApplyReview (peer : PeerTransport) (localIdentity verified explicit : Bool)
    (reviewed current : String) : Bool :=
  peer == .localIPC && localIdentity && verified && explicit && reviewed != "" && reviewed == current

theorem review_requires_current_local_copy
    (peer : PeerTransport) (localIdentity verified explicit : Bool)
    (reviewed current : String)
    (h : canApplyReview peer localIdentity verified explicit reviewed current = true) :
    peer = .localIPC ∧ localIdentity = true ∧ verified = true ∧ explicit = true ∧
      reviewed ≠ "" ∧ reviewed = current := by
  simpa [canApplyReview, and_assoc] using h

structure SetupScriptRunInput where
  ledger : HookLedgerRecord
  currentSha : String
  approveTrust : Bool
  deriving DecidableEq, Repr

structure SetupScriptRunResult where
  executed : Bool
  blockedUntrusted : Bool
  deriving DecidableEq, Repr

def evaluateSetupScriptRun
    (peer : PeerTransport)
    (inp : SetupScriptRunInput) : SetupScriptRunResult :=
  if !authorizeOp peer .projectConfigRunScript then
    { executed := false, blockedUntrusted := true }
  else if inp.approveTrust && peer == .localIPC then
    { executed := true, blockedUntrusted := false }
  else if evaluateHookTrust inp.ledger inp.currentSha == .trusted then
    { executed := true, blockedUntrusted := false }
  else
    { executed := false, blockedUntrusted := true }

theorem untrusted_setup_script_never_executes
    (peer : PeerTransport)
    (ledger : HookLedgerRecord)
    (currentSha : String)
    (hNotTrusted : evaluateHookTrust ledger currentSha ≠ .trusted) :
    (evaluateSetupScriptRun peer { ledger := ledger, currentSha := currentSha, approveTrust := false }).executed = false ∧
    (evaluateSetupScriptRun peer { ledger := ledger, currentSha := currentSha, approveTrust := false }).blockedUntrusted = true ∧
    (evaluateSetupScriptRun .pairedP2P { ledger := ledger, currentSha := currentSha, approveTrust := true }).executed = false := by
  have hTrustFalse : (evaluateHookTrust ledger currentSha == .trusted) = false :=
    beq_false_of_ne hNotTrusted
  refine ⟨?_, ?_, ?_⟩
  · cases peer <;> simp [evaluateSetupScriptRun, authorizeOp, opTrustTier, hTrustFalse]
  · cases peer <;> simp [evaluateSetupScriptRun, authorizeOp, opTrustTier, hTrustFalse]
  · simp [evaluateSetupScriptRun, authorizeOp, opTrustTier]

theorem paired_device_cannot_take_over_session :
    authorizeOp .pairedP2P .sessionTakeoverLocal = false ∧
    authorizeOp .unpaired .sessionTakeoverLocal = false ∧
    authorizeOp .localIPC .sessionTakeoverLocal = true := by
  decide

def isLocalSessionControl : ClefOp → Bool
  | .sessionRevert        => true
  | .sessionRevise          => true
  | .sessionSelectResponse  => true
  | .sessionNotes           => true
  | .sessionGoal            => true
  | .sessionProcesses       => true
  | .sessionQueueRecover    => true
  | .sessionImportPreview => true
  | .sessionImportApply   => true
  | _                     => false

theorem paired_device_cannot_control_local_history
    (op : ClefOp)
    (hOp : isLocalSessionControl op = true) :
    authorizeOp .pairedP2P op = false ∧
    authorizeOp .unpaired op = false ∧
    authorizeOp .localIPC op = true := by
  cases op <;> simp [isLocalSessionControl] at hOp <;>
    simp [authorizeOp, opTrustTier]

def isStorageCleanupOrHostAppOp : ClefOp → Bool
  | .storageCleanupScan  => true
  | .storageCleanupRun   => true
  | .toolsDetectHostApps => true
  | _                    => false

theorem paired_device_cannot_cleanup_or_detect_host_apps
    (op : ClefOp)
    (hOp : isStorageCleanupOrHostAppOp op = true) :
    authorizeOp .pairedP2P op = false ∧
    authorizeOp .unpaired op = false ∧
    authorizeOp .localIPC op = true := by
  cases op <;> simp [isStorageCleanupOrHostAppOp] at hOp <;>
    simp [authorizeOp, opTrustTier]


structure LocalThreadEdit where
  localIdentity : Bool
  localThread : Bool
  expectedEpoch : Nat
  actualEpoch : Nat
  expectedVersion : String
  actualVersion : String

def currentEdit (request : LocalThreadEdit) : Bool :=
  request.localIdentity && request.localThread &&
  request.expectedEpoch == request.actualEpoch &&
  request.expectedVersion != "" && request.expectedVersion == request.actualVersion

def selectResponse (peer : PeerTransport) (request : LocalThreadEdit)
    (idle queueEmpty goalInactive sameReceiver : Bool) : Bool :=
  authorizeOp peer .sessionSelectResponse && currentEdit request &&
  idle && queueEmpty && goalInactive && sameReceiver

theorem selection_requires_open_local_history
    (peer : PeerTransport) (request : LocalThreadEdit) (idle queueEmpty goalInactive sameReceiver : Bool)
    (accepted : selectResponse peer request idle queueEmpty goalInactive sameReceiver = true) :
    peer = .localIPC ∧ request.localIdentity = true ∧ request.localThread = true ∧
    request.expectedEpoch = request.actualEpoch ∧ request.expectedVersion ≠ "" ∧
    request.expectedVersion = request.actualVersion ∧ idle = true ∧ queueEmpty = true ∧
    goalInactive = true ∧ sameReceiver = true := by
  cases peer <;> simp [selectResponse, authorizeOp, opTrustTier, currentEdit, and_assoc] at accepted ⊢
  exact accepted

def changeMemory (peer : PeerTransport) (request : LocalThreadEdit)
    (idle started before after : Bool) : Bool :=
  authorizeOp peer .sessionNotes && currentEdit request && idle && (!started || before == after)

theorem started_memory_use_is_fixed
    (peer : PeerTransport) (request : LocalThreadEdit) (idle before after : Bool)
    (accepted : changeMemory peer request idle true before after = true) :
    request.expectedEpoch = request.actualEpoch ∧ request.expectedVersion = request.actualVersion ∧
    idle = true ∧ before = after := by
  simp [changeMemory, currentEdit, and_assoc] at accepted
  exact ⟨accepted.2.2.2.1, accepted.2.2.2.2.2.1, accepted.2.2.2.2.2.2⟩

structure PageOwner where
  userProfile : Bool
  activeAgent : Bool
  agentDocument : Bool
  handoff : Option Nat

def admitPageUser (page : PageOwner) : Bool :=
  page.userProfile && !page.activeAgent && !page.agentDocument && page.handoff.isNone

def commitDocument (page : PageOwner) (token : Nat) : PageOwner :=
  if page.handoff == some token && !page.activeAgent && !page.agentDocument then
    { page with handoff := none }
  else page

theorem superseded_navigation_cannot_reclaim_page
    (page : PageOwner) (expected stale : Nat)
    (pending : page.handoff = some expected) (different : expected ≠ stale) :
    admitPageUser (commitDocument page stale) = false := by
  simp [admitPageUser, commitDocument, pending, different]

def publishDownload (page : PageOwner) (userGesture mainFrame originAllowed targetAllowed : Bool) : Bool :=
  admitPageUser page && userGesture && mainFrame && originAllowed && targetAllowed

theorem download_requires_current_user_and_both_origins
    (page : PageOwner) (userGesture mainFrame originAllowed targetAllowed : Bool)
    (accepted : publishDownload page userGesture mainFrame originAllowed targetAllowed = true) :
    page.userProfile = true ∧ page.activeAgent = false ∧ page.agentDocument = false ∧
    page.handoff = none ∧ userGesture = true ∧ mainFrame = true ∧
    originAllowed = true ∧ targetAllowed = true := by
  simpa [publishDownload, admitPageUser, and_assoc] using accepted

end SolirClef
