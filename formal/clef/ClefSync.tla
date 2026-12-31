--------------------------- MODULE ClefSync ---------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
  MaxEpoch,
  MaxSeq,
  MaxNonces,
  MaxActiveDomains,
  Topics,
  WorkspacePaths,
  ProtectedPaths,
  WorktreeRootPaths,
  SecretKeys

PeerTiers == {"local_ipc", "paired_p2p"}
PtyLanes == {"sandboxed", "host_shell"}
AllPaths == WorkspacePaths \cup ProtectedPaths
AllWorktreeTargets == WorktreeRootPaths \cup WorkspacePaths \cup ProtectedPaths
HookHashes == {"h1"}
PluginCaps == {"workspace_read", "network_egress"}
GuardianActionClasses == {"low_risk_workspace", "kernel_redline"}

VARIABLES
  epoch,
  serverSeq,
  clientEpoch,
  clientSeq,
  replayPending,
  sessionsCreated,
  persistedSessions,
  discoveryGranted,
  discoveryPeers,
  hostScanned,
  pathGrants,
  pathGrantPeers,
  maasConfigured,
  maasPeers,
  keychainSecrets,
  ramSecrets,
  diskSecrets,
  clefRpcSecrets,
  computerUseEnabled,
  computerUsePeers,
  computerUseHostActive,
  computerUseObservedReady,
  runState,
  nonceIssued,
  nonceConsumed,
  deviceSigned,
  daemonStamped,
  sandboxedPtyActive,
  hostShellActive,
  ptyMutationPeers,
  ptyStdinLanes,
  agentPtyLanes,
  pairedListedPtyLanes,
  browserActionExecuted,
  browserLastAuthorized,
  browserLastTargetAllowed,
  activeWorktrees,
  worktreeMutationPeers,
  agentPtyWritePolicyApproved,
  agentPtyWriteExecuted,
  guardianEnabled,
  guardianAllowedRedline,
  hookTrustedHashes,
  hookExecutedHashes,
  hookMutationPeers,
  agentEnvSecrets,
  relayLeasesIssued,
  pluginTrustedCaps,
  pluginAutoAppliedGrowth,
  governanceMutationPeers,
  dagDepCompleted,
  dagGateResolved,
  dagTaskDispatched,
  dagMutationPeers,
  a2uiActionPeers,
  a2uiActionSubmitted

syncVars == <<
  epoch, serverSeq, clientEpoch, clientSeq, replayPending,
  sessionsCreated, persistedSessions
>>

sandboxVars == <<
  discoveryGranted, discoveryPeers, hostScanned, pathGrants, pathGrantPeers
>>

secretVars == <<
  maasConfigured, maasPeers, keychainSecrets, ramSecrets, diskSecrets, clefRpcSecrets
>>

computerUseVars == <<
  computerUseEnabled, computerUsePeers, computerUseHostActive, computerUseObservedReady
>>

approvalVars == <<
  runState, nonceIssued, nonceConsumed, deviceSigned, daemonStamped
>>

ptyVars == <<
  sandboxedPtyActive, hostShellActive, ptyMutationPeers,
  ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes,
  agentPtyWritePolicyApproved, agentPtyWriteExecuted
>>

browserVars == <<
  browserActionExecuted, browserLastAuthorized, browserLastTargetAllowed
>>

worktreeVars == <<
  activeWorktrees, worktreeMutationPeers
>>

governanceVars == <<
  guardianEnabled, guardianAllowedRedline, hookTrustedHashes, hookExecutedHashes,
  hookMutationPeers, agentEnvSecrets, relayLeasesIssued, pluginTrustedCaps,
  pluginAutoAppliedGrowth, governanceMutationPeers
>>

dagVars == <<
  dagDepCompleted, dagGateResolved, dagTaskDispatched, dagMutationPeers
>>

a2uiVars == <<
  a2uiActionPeers, a2uiActionSubmitted
>>

vars == <<
  epoch, serverSeq, clientEpoch, clientSeq, replayPending,
  sessionsCreated, persistedSessions,
  discoveryGranted, discoveryPeers, hostScanned, pathGrants, pathGrantPeers,
  maasConfigured, maasPeers, keychainSecrets, ramSecrets, diskSecrets, clefRpcSecrets,
  computerUseEnabled, computerUsePeers, computerUseHostActive, computerUseObservedReady,
  runState, nonceIssued, nonceConsumed, deviceSigned, daemonStamped,
  sandboxedPtyActive, hostShellActive, ptyMutationPeers,
  ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes,
  agentPtyWritePolicyApproved, agentPtyWriteExecuted,
  browserActionExecuted, browserLastAuthorized, browserLastTargetAllowed,
  activeWorktrees, worktreeMutationPeers,
  guardianEnabled, guardianAllowedRedline, hookTrustedHashes, hookExecutedHashes,
  hookMutationPeers, agentEnvSecrets, relayLeasesIssued, pluginTrustedCaps,
  pluginAutoAppliedGrowth, governanceMutationPeers,
  dagDepCompleted, dagGateResolved, dagTaskDispatched, dagMutationPeers,
  a2uiActionPeers, a2uiActionSubmitted
>>

sandboxDomainActive ==
  discoveryGranted \/ hostScanned \/ pathGrants /= {}

secretDomainActive ==
  maasConfigured \/ keychainSecrets /= {} \/ ramSecrets /= {}

computerUseDomainActive ==
  computerUseEnabled \/ computerUseHostActive \/ computerUseObservedReady \/ computerUsePeers /= {}

approvalDomainActive ==
  runState /= "idle"

ptyDomainActive ==
  sandboxedPtyActive \/ hostShellActive \/ ptyMutationPeers /= {} \/
  ptyStdinLanes /= {} \/ agentPtyLanes /= {} \/ pairedListedPtyLanes /= {} \/
  agentPtyWriteExecuted

browserDomainActive ==
  browserActionExecuted

worktreeDomainActive ==
  activeWorktrees /= {} \/ worktreeMutationPeers /= {}

governanceDomainActive ==
  guardianEnabled \/ relayLeasesIssued \/ governanceMutationPeers /= {}

hookDomainActive ==
  hookTrustedHashes /= {} \/ hookExecutedHashes /= {} \/ hookMutationPeers /= {}

dagDomainActive ==
  dagDepCompleted \/ dagGateResolved \/ dagTaskDispatched \/ dagMutationPeers /= {}

a2uiDomainActive ==
  a2uiActionSubmitted \/ a2uiActionPeers /= {}

ActiveControlDomains ==
  (IF sandboxDomainActive THEN 1 ELSE 0) +
  (IF secretDomainActive THEN 1 ELSE 0) +
  (IF computerUseDomainActive THEN 1 ELSE 0) +
  (IF approvalDomainActive THEN 1 ELSE 0) +
  (IF ptyDomainActive THEN 1 ELSE 0) +
  (IF browserDomainActive THEN 1 ELSE 0) +
  (IF worktreeDomainActive THEN 1 ELSE 0) +
  (IF governanceDomainActive THEN 1 ELSE 0) +
  (IF hookDomainActive THEN 1 ELSE 0) +
  (IF dagDomainActive THEN 1 ELSE 0) +
  (IF a2uiDomainActive THEN 1 ELSE 0)

CanActivateDomain(alreadyActive) ==
  alreadyActive \/ ActiveControlDomains < MaxActiveDomains

AuthorizeLocalOnly(peer) ==
  peer = "local_ipc"

TopicMaxSeq(t) ==
  IF t = "sessions" THEN MaxSeq ELSE 1

TypeOK ==
  /\ epoch \in 1..MaxEpoch
  /\ serverSeq \in [Topics -> 0..MaxSeq]
  /\ clientEpoch \in [Topics -> 1..MaxEpoch]
  /\ clientSeq \in [Topics -> 0..MaxSeq]
  /\ replayPending \in [Topics -> BOOLEAN]
  /\ sessionsCreated \in BOOLEAN
  /\ persistedSessions \in BOOLEAN
  /\ discoveryGranted \in BOOLEAN
  /\ discoveryPeers \subseteq PeerTiers
  /\ hostScanned \in BOOLEAN
  /\ pathGrants \subseteq AllPaths
  /\ pathGrantPeers \subseteq PeerTiers
  /\ maasConfigured \in BOOLEAN
  /\ maasPeers \subseteq PeerTiers
  /\ keychainSecrets \subseteq SecretKeys
  /\ ramSecrets \subseteq SecretKeys
  /\ diskSecrets \subseteq SecretKeys
  /\ clefRpcSecrets \subseteq SecretKeys
  /\ computerUseEnabled \in BOOLEAN
  /\ computerUsePeers \subseteq PeerTiers
  /\ computerUseHostActive \in BOOLEAN
  /\ computerUseObservedReady \in BOOLEAN
  /\ runState \in {"idle", "waiting_approval", "resumed", "rejected"}
  /\ nonceIssued \in 0..MaxNonces
  /\ nonceConsumed \in 0..MaxNonces
  /\ deviceSigned \in BOOLEAN
  /\ daemonStamped \in BOOLEAN
  /\ sandboxedPtyActive \in BOOLEAN
  /\ hostShellActive \in BOOLEAN
  /\ ptyMutationPeers \subseteq PeerTiers
  /\ ptyStdinLanes \subseteq PtyLanes
  /\ agentPtyLanes \subseteq PtyLanes
  /\ pairedListedPtyLanes \subseteq PtyLanes
  /\ browserActionExecuted \in BOOLEAN
  /\ browserLastAuthorized \in BOOLEAN
  /\ browserLastTargetAllowed \in BOOLEAN
  /\ activeWorktrees \subseteq AllWorktreeTargets
  /\ worktreeMutationPeers \subseteq PeerTiers
  /\ agentPtyWritePolicyApproved \in BOOLEAN
  /\ agentPtyWriteExecuted \in BOOLEAN
  /\ guardianEnabled \in BOOLEAN
  /\ guardianAllowedRedline \in BOOLEAN
  /\ hookTrustedHashes \subseteq HookHashes
  /\ hookExecutedHashes \subseteq HookHashes
  /\ hookMutationPeers \subseteq PeerTiers
  /\ agentEnvSecrets \subseteq SecretKeys
  /\ relayLeasesIssued \in BOOLEAN
  /\ pluginTrustedCaps \subseteq PluginCaps
  /\ pluginAutoAppliedGrowth \in BOOLEAN
  /\ governanceMutationPeers \subseteq PeerTiers
  /\ dagDepCompleted \in BOOLEAN
  /\ dagGateResolved \in BOOLEAN
  /\ dagTaskDispatched \in BOOLEAN
  /\ dagMutationPeers \subseteq PeerTiers
  /\ a2uiActionPeers \subseteq PeerTiers
  /\ a2uiActionSubmitted \in BOOLEAN

Init ==
  /\ epoch = 1
  /\ serverSeq = [t \in Topics |-> 0]
  /\ clientEpoch = [t \in Topics |-> 1]
  /\ clientSeq = [t \in Topics |-> 0]
  /\ replayPending = [t \in Topics |-> FALSE]
  /\ sessionsCreated = FALSE
  /\ persistedSessions = FALSE
  /\ discoveryGranted = FALSE
  /\ discoveryPeers = {}
  /\ hostScanned = FALSE
  /\ pathGrants = {}
  /\ pathGrantPeers = {}
  /\ maasConfigured = FALSE
  /\ maasPeers = {}
  /\ keychainSecrets = {}
  /\ ramSecrets = {}
  /\ diskSecrets = {}
  /\ clefRpcSecrets = {}
  /\ computerUseEnabled = FALSE
  /\ computerUsePeers = {}
  /\ computerUseHostActive = FALSE
  /\ computerUseObservedReady = FALSE
  /\ runState = "idle"
  /\ nonceIssued = 0
  /\ nonceConsumed = 0
  /\ deviceSigned = FALSE
  /\ daemonStamped = FALSE
  /\ sandboxedPtyActive = FALSE
  /\ hostShellActive = FALSE
  /\ ptyMutationPeers = {}
  /\ ptyStdinLanes = {}
  /\ agentPtyLanes = {}
  /\ pairedListedPtyLanes = {}
  /\ browserActionExecuted = FALSE
  /\ browserLastAuthorized = FALSE
  /\ browserLastTargetAllowed = FALSE
  /\ activeWorktrees = {}
  /\ worktreeMutationPeers = {}
  /\ agentPtyWritePolicyApproved = FALSE
  /\ agentPtyWriteExecuted = FALSE
  /\ guardianEnabled = FALSE
  /\ guardianAllowedRedline = FALSE
  /\ hookTrustedHashes = {}
  /\ hookExecutedHashes = {}
  /\ hookMutationPeers = {}
  /\ agentEnvSecrets = {}
  /\ relayLeasesIssued = FALSE
  /\ pluginTrustedCaps = {"workspace_read"}
  /\ pluginAutoAppliedGrowth = FALSE
  /\ governanceMutationPeers = {}
  /\ dagDepCompleted = FALSE
  /\ dagGateResolved = FALSE
  /\ dagTaskDispatched = FALSE
  /\ dagMutationPeers = {}
  /\ a2uiActionPeers = {}
  /\ a2uiActionSubmitted = FALSE

ServerPublish(t) ==
  /\ t \in Topics
  /\ serverSeq[t] < TopicMaxSeq(t)
  /\ serverSeq' = [serverSeq EXCEPT ![t] = @ + 1]
  /\ IF t = "sessions"
     THEN /\ sessionsCreated' = TRUE
          /\ persistedSessions' = TRUE
     ELSE UNCHANGED <<sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<epoch, clientEpoch, clientSeq, replayPending>>
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

DaemonRestart ==
  /\ epoch < MaxEpoch
  /\ epoch' = epoch + 1
  /\ serverSeq' = [t \in Topics |-> 0]
  /\ ramSecrets' = {}
  /\ computerUseHostActive' = FALSE
  /\ computerUseObservedReady' = FALSE
  /\ sandboxedPtyActive' = FALSE
  /\ hostShellActive' = FALSE
  /\ browserActionExecuted' = FALSE
  /\ browserLastAuthorized' = FALSE
  /\ browserLastTargetAllowed' = FALSE
  /\ relayLeasesIssued' = FALSE
  /\ UNCHANGED <<clientEpoch, clientSeq, replayPending, sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<sandboxVars, approvalVars, worktreeVars, dagVars, a2uiVars>>
  /\ UNCHANGED <<maasConfigured, maasPeers, keychainSecrets, diskSecrets, clefRpcSecrets>>
  /\ UNCHANGED <<computerUseEnabled, computerUsePeers>>
  /\ UNCHANGED <<ptyMutationPeers, ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes, agentPtyWritePolicyApproved, agentPtyWriteExecuted>>
  /\ UNCHANGED <<guardianEnabled, guardianAllowedRedline, hookTrustedHashes, hookExecutedHashes, hookMutationPeers, agentEnvSecrets, pluginTrustedCaps, pluginAutoAppliedGrowth, governanceMutationPeers>>

ClientApplyNextDelta(t) ==
  /\ t \in Topics
  /\ replayPending[t] = FALSE
  /\ clientEpoch[t] = epoch
  /\ clientSeq[t] < serverSeq[t]
  /\ clientSeq' = [clientSeq EXCEPT ![t] = @ + 1]
  /\ UNCHANGED <<epoch, serverSeq, clientEpoch, replayPending, sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

ClientDetectForwardGap(t) ==
  /\ t \in Topics
  /\ replayPending[t] = FALSE
  /\ clientEpoch[t] = epoch
  /\ clientSeq[t] + 1 < serverSeq[t]
  /\ replayPending' = [replayPending EXCEPT ![t] = TRUE]
  /\ UNCHANGED <<epoch, serverSeq, clientEpoch, clientSeq, sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

ClientSyncHelloReplay(t) ==
  /\ t \in Topics
  /\ replayPending[t] = TRUE
  /\ clientEpoch[t] = epoch
  /\ IF clientSeq[t] < serverSeq[t]
     THEN /\ clientSeq' = [clientSeq EXCEPT ![t] = @ + 1]
          /\ replayPending' = [replayPending EXCEPT ![t] = (clientSeq[t] + 1 < serverSeq[t])]
     ELSE /\ UNCHANGED clientSeq
          /\ replayPending' = [replayPending EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<epoch, serverSeq, clientEpoch, sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

ClientSyncHelloSnapshot(t) ==
  /\ t \in Topics
  /\ clientEpoch[t] /= epoch
  /\ clientEpoch' = [clientEpoch EXCEPT ![t] = epoch]
  /\ clientSeq' = [clientSeq EXCEPT ![t] = serverSeq[t]]
  /\ replayPending' = [replayPending EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<epoch, serverSeq, sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

GrantDiscovery(peer) ==
  /\ CanActivateDomain(sandboxDomainActive)
  /\ peer \in PeerTiers
  /\ AuthorizeLocalOnly(peer)
  /\ discoveryGranted = FALSE
  /\ discoveryGranted' = TRUE
  /\ discoveryPeers' = discoveryPeers \cup {peer}
  /\ UNCHANGED <<hostScanned, pathGrants, pathGrantPeers>>
  /\ UNCHANGED <<syncVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

RunHostScan ==
  /\ discoveryGranted = TRUE
  /\ hostScanned = FALSE
  /\ hostScanned' = TRUE
  /\ UNCHANGED <<discoveryGranted, discoveryPeers, pathGrants, pathGrantPeers>>
  /\ UNCHANGED <<syncVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

GrantExternalPath(peer, p) ==
  /\ CanActivateDomain(sandboxDomainActive)
  /\ peer \in PeerTiers
  /\ AuthorizeLocalOnly(peer)
  /\ p \in AllPaths
  /\ p \notin ProtectedPaths
  /\ p \notin pathGrants
  /\ pathGrants' = pathGrants \cup {p}
  /\ pathGrantPeers' = pathGrantPeers \cup {peer}
  /\ UNCHANGED <<discoveryGranted, discoveryPeers, hostScanned>>
  /\ UNCHANGED <<syncVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

KeychainSetSecret(k) ==
  /\ CanActivateDomain(secretDomainActive)
  /\ k \in SecretKeys
  /\ k \notin keychainSecrets
  /\ keychainSecrets' = keychainSecrets \cup {k}
  /\ UNCHANGED <<maasConfigured, maasPeers, ramSecrets, diskSecrets, clefRpcSecrets>>
  /\ UNCHANGED <<syncVars, sandboxVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

StdinSecretsSync ==
  /\ keychainSecrets /= ramSecrets
  /\ ramSecrets' = keychainSecrets
  /\ UNCHANGED <<maasConfigured, maasPeers, keychainSecrets, diskSecrets, clefRpcSecrets>>
  /\ UNCHANGED <<syncVars, sandboxVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

MutateMaaS(peer) ==
  /\ CanActivateDomain(secretDomainActive)
  /\ peer \in PeerTiers
  /\ AuthorizeLocalOnly(peer)
  /\ maasConfigured = FALSE
  /\ maasConfigured' = TRUE
  /\ maasPeers' = maasPeers \cup {peer}
  /\ UNCHANGED <<keychainSecrets, ramSecrets, diskSecrets, clefRpcSecrets>>
  /\ UNCHANGED <<syncVars, sandboxVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

SetComputerUse(peer, enable) ==
  /\ CanActivateDomain(computerUseDomainActive)
  /\ peer \in PeerTiers
  /\ AuthorizeLocalOnly(peer)
  /\ enable \in BOOLEAN
  /\ computerUseEnabled /= enable
  /\ computerUseEnabled' = enable
  /\ computerUsePeers' = computerUsePeers \cup {peer}
  /\ UNCHANGED <<computerUseHostActive, computerUseObservedReady>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

SyncComputerUseEndpoint(ready) ==
  /\ CanActivateDomain(computerUseDomainActive)
  /\ ready \in BOOLEAN
  /\ computerUseObservedReady /= ready
  /\ computerUseObservedReady' = ready
  /\ computerUseHostActive' = ready
  /\ UNCHANGED <<computerUseEnabled, computerUsePeers>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

CanAttachComputerUse(hasWorkspaceMode) ==
  ~hasWorkspaceMode /\ computerUseEnabled /\ computerUseHostActive

RequestApproval ==
  /\ CanActivateDomain(approvalDomainActive)
  /\ runState = "idle"
  /\ nonceIssued < MaxNonces
  /\ runState' = "waiting_approval"
  /\ nonceIssued' = nonceIssued + 1
  /\ deviceSigned' = FALSE
  /\ daemonStamped' = FALSE
  /\ UNCHANGED <<nonceConsumed>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

DeviceSignApproval ==
  /\ runState = "waiting_approval"
  /\ deviceSigned = FALSE
  /\ deviceSigned' = TRUE
  /\ UNCHANGED <<runState, nonceIssued, nonceConsumed, daemonStamped>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

VerifyAndResume ==
  /\ runState = "waiting_approval"
  /\ deviceSigned = TRUE
  /\ nonceConsumed < nonceIssued
  /\ nonceConsumed' = nonceIssued
  /\ daemonStamped' = TRUE
  /\ runState' = "resumed"
  /\ UNCHANGED <<nonceIssued, deviceSigned>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

RejectInvalidApproval ==
  /\ runState = "waiting_approval"
  /\ deviceSigned = FALSE
  /\ runState' = "rejected"
  /\ UNCHANGED <<nonceIssued, nonceConsumed, deviceSigned, daemonStamped>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

SpawnSandboxedPTY(tier) ==
  /\ CanActivateDomain(ptyDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ sandboxedPtyActive = FALSE
  /\ sandboxedPtyActive' = TRUE
  /\ ptyMutationPeers' = ptyMutationPeers \cup {tier}
  /\ UNCHANGED <<hostShellActive, ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes, agentPtyWritePolicyApproved, agentPtyWriteExecuted>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

SpawnHostShell(tier) ==
  /\ CanActivateDomain(ptyDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ hostShellActive = FALSE
  /\ hostShellActive' = TRUE
  /\ ptyMutationPeers' = ptyMutationPeers \cup {tier}
  /\ UNCHANGED <<sandboxedPtyActive, ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes, agentPtyWritePolicyApproved, agentPtyWriteExecuted>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

WritePTYStdin(tier, lane) ==
  /\ tier \in PeerTiers
  /\ lane \in PtyLanes
  /\ AuthorizeLocalOnly(tier)
  /\ IF lane = "sandboxed" THEN sandboxedPtyActive = TRUE ELSE hostShellActive = TRUE
  /\ lane \notin ptyStdinLanes
  /\ ptyStdinLanes' = ptyStdinLanes \cup {lane}
  /\ ptyMutationPeers' = ptyMutationPeers \cup {tier}
  /\ UNCHANGED <<sandboxedPtyActive, hostShellActive, agentPtyLanes, pairedListedPtyLanes, agentPtyWritePolicyApproved, agentPtyWriteExecuted>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

ResizePTY(tier, lane) ==
  /\ tier \in PeerTiers
  /\ lane \in PtyLanes
  /\ AuthorizeLocalOnly(tier)
  /\ IF lane = "sandboxed" THEN sandboxedPtyActive = TRUE ELSE hostShellActive = TRUE
  /\ ptyMutationPeers' = ptyMutationPeers \cup {tier}
  /\ UNCHANGED <<sandboxedPtyActive, hostShellActive, ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes, agentPtyWritePolicyApproved, agentPtyWriteExecuted>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

KillPTY(tier, lane) ==
  /\ tier \in PeerTiers
  /\ lane \in PtyLanes
  /\ AuthorizeLocalOnly(tier)
  /\ IF lane = "sandboxed"
     THEN /\ sandboxedPtyActive = TRUE
          /\ sandboxedPtyActive' = FALSE
          /\ UNCHANGED hostShellActive
     ELSE /\ hostShellActive = TRUE
          /\ hostShellActive' = FALSE
          /\ UNCHANGED sandboxedPtyActive
  /\ ptyMutationPeers' = ptyMutationPeers \cup {tier}
  /\ UNCHANGED <<ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes, agentPtyWritePolicyApproved, agentPtyWriteExecuted>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

AgentReadOrWritePTY(lane, policyAllowed) ==
  /\ lane \in PtyLanes
  /\ policyAllowed \in BOOLEAN
  /\ lane = "sandboxed"
  /\ sandboxedPtyActive = TRUE
  /\ policyAllowed = TRUE
  /\ ~agentPtyWriteExecuted
  /\ agentPtyLanes' = agentPtyLanes \cup {lane}
  /\ agentPtyWritePolicyApproved' = policyAllowed
  /\ agentPtyWriteExecuted' = TRUE
  /\ UNCHANGED <<sandboxedPtyActive, hostShellActive, ptyMutationPeers, ptyStdinLanes, pairedListedPtyLanes>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

PairedListPTYs ==
  /\ (sandboxedPtyActive \/ hostShellActive)
  /\ LET visible == IF sandboxedPtyActive THEN {"sandboxed"} ELSE {}
     IN /\ pairedListedPtyLanes' = pairedListedPtyLanes \cup visible
        /\ UNCHANGED <<sandboxedPtyActive, hostShellActive, ptyMutationPeers, ptyStdinLanes, agentPtyLanes, agentPtyWritePolicyApproved, agentPtyWriteExecuted>>
        /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

AgentBrowserAction(authorized, targetAllowed) ==
  /\ CanActivateDomain(browserDomainActive)
  /\ authorized \in BOOLEAN
  /\ targetAllowed \in BOOLEAN
  /\ authorized = TRUE
  /\ targetAllowed = TRUE
  /\ browserActionExecuted = FALSE
  /\ browserActionExecuted' = TRUE
  /\ browserLastAuthorized' = authorized
  /\ browserLastTargetAllowed' = targetAllowed
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, worktreeVars, governanceVars, dagVars, a2uiVars>>

WorktreeCreate(tier, targetPath) ==
  /\ CanActivateDomain(worktreeDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ targetPath \in AllWorktreeTargets
  /\ targetPath \in WorktreeRootPaths
  /\ targetPath \notin ProtectedPaths
  /\ targetPath \notin activeWorktrees
  /\ activeWorktrees' = activeWorktrees \cup {targetPath}
  /\ worktreeMutationPeers' = worktreeMutationPeers \cup {tier}
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, governanceVars, dagVars, a2uiVars>>

WorktreeDelete(tier) ==
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ activeWorktrees /= {}
  /\ \E p \in activeWorktrees :
       activeWorktrees' = activeWorktrees \ {p}
  /\ worktreeMutationPeers' = worktreeMutationPeers \cup {tier}
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, governanceVars, dagVars, a2uiVars>>

VerifiedMerge(tier, reviewed, passed, current) ==
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ CanActivateDomain(worktreeDomainActive)
  /\ reviewed /\ passed /\ current
  /\ UNCHANGED activeWorktrees
  /\ worktreeMutationPeers' = worktreeMutationPeers \cup {tier}
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, governanceVars, dagVars, a2uiVars>>

CoordinationSettingsOrResolve(tier) ==
  /\ CanActivateDomain(governanceDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ tier \notin governanceMutationPeers
  /\ governanceMutationPeers' = governanceMutationPeers \cup {tier}
  /\ UNCHANGED <<guardianEnabled, guardianAllowedRedline, hookTrustedHashes, hookExecutedHashes, hookMutationPeers, agentEnvSecrets, relayLeasesIssued, pluginTrustedCaps, pluginAutoAppliedGrowth>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, dagVars, a2uiVars>>

SetGuardianPolicy(tier) ==
  /\ CanActivateDomain(governanceDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ guardianEnabled = FALSE
  /\ guardianEnabled' = TRUE
  /\ governanceMutationPeers' = governanceMutationPeers \cup {tier}
  /\ UNCHANGED <<guardianAllowedRedline, hookTrustedHashes, hookExecutedHashes, hookMutationPeers, agentEnvSecrets, relayLeasesIssued, pluginTrustedCaps, pluginAutoAppliedGrowth>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, dagVars, a2uiVars>>

GuardianTriage(actionClass) ==
  /\ actionClass \in GuardianActionClasses
  /\ guardianEnabled = TRUE
  /\ guardianAllowedRedline' = IF actionClass = "kernel_redline" THEN FALSE ELSE guardianAllowedRedline
  /\ UNCHANGED <<guardianEnabled, hookTrustedHashes, hookExecutedHashes, hookMutationPeers, agentEnvSecrets, relayLeasesIssued, pluginTrustedCaps, pluginAutoAppliedGrowth, governanceMutationPeers>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, dagVars, a2uiVars>>

TrustHookHash(tier, h) ==
  /\ CanActivateDomain(hookDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ h \in HookHashes
  /\ h \notin hookTrustedHashes
  /\ hookTrustedHashes' = hookTrustedHashes \cup {h}
  /\ hookMutationPeers' = hookMutationPeers \cup {tier}
  /\ UNCHANGED <<guardianEnabled, guardianAllowedRedline, hookExecutedHashes, agentEnvSecrets, relayLeasesIssued, pluginTrustedCaps, pluginAutoAppliedGrowth, governanceMutationPeers>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, dagVars, a2uiVars>>

ExecuteHook(h) ==
  /\ h \in HookHashes
  /\ h \in hookTrustedHashes
  /\ h \notin hookExecutedHashes
  /\ hookExecutedHashes' = hookExecutedHashes \cup {h}
  /\ UNCHANGED <<guardianEnabled, guardianAllowedRedline, hookTrustedHashes, hookMutationPeers, agentEnvSecrets, relayLeasesIssued, pluginTrustedCaps, pluginAutoAppliedGrowth, governanceMutationPeers>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, dagVars, a2uiVars>>

IssueRelayLease(k) ==
  /\ CanActivateDomain(governanceDomainActive)
  /\ k \in SecretKeys
  /\ ~relayLeasesIssued
  /\ relayLeasesIssued' = TRUE
  /\ UNCHANGED <<guardianEnabled, guardianAllowedRedline, hookTrustedHashes, hookExecutedHashes, hookMutationPeers, agentEnvSecrets, pluginTrustedCaps, pluginAutoAppliedGrowth, governanceMutationPeers>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, dagVars, a2uiVars>>

PluginAutoApplyUpdate(nextCaps) ==
  /\ CanActivateDomain(governanceDomainActive)
  /\ nextCaps \subseteq PluginCaps
  /\ nextCaps \subseteq pluginTrustedCaps
  /\ pluginAutoAppliedGrowth' = FALSE
  /\ UNCHANGED <<guardianEnabled, guardianAllowedRedline, hookTrustedHashes, hookExecutedHashes, hookMutationPeers, agentEnvSecrets, relayLeasesIssued, pluginTrustedCaps, governanceMutationPeers>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, dagVars, a2uiVars>>

CompleteDagDependency(tier) ==
  /\ CanActivateDomain(dagDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ dagDepCompleted = FALSE
  /\ dagDepCompleted' = TRUE
  /\ dagMutationPeers' = dagMutationPeers \cup {tier}
  /\ UNCHANGED <<dagGateResolved, dagTaskDispatched>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, a2uiVars>>

ResolveDagGate(tier) ==
  /\ CanActivateDomain(dagDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ dagGateResolved = FALSE
  /\ dagGateResolved' = TRUE
  /\ dagMutationPeers' = dagMutationPeers \cup {tier}
  /\ UNCHANGED <<dagDepCompleted, dagTaskDispatched>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, a2uiVars>>

DispatchDagTask(tier) ==
  /\ CanActivateDomain(dagDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ dagDepCompleted = TRUE
  /\ dagGateResolved = TRUE
  /\ dagTaskDispatched = FALSE
  /\ dagTaskDispatched' = TRUE
  /\ dagMutationPeers' = dagMutationPeers \cup {tier}
  /\ UNCHANGED <<dagDepCompleted, dagGateResolved>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, a2uiVars>>

SubmitA2uiAction(peer) ==
  /\ CanActivateDomain(a2uiDomainActive)
  /\ peer \in PeerTiers
  /\ a2uiActionSubmitted = FALSE
  /\ a2uiActionSubmitted' = TRUE
  /\ a2uiActionPeers' = a2uiActionPeers \cup {peer}
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars, worktreeVars, governanceVars, dagVars>>

Quiescent ==
  /\ \A t \in Topics :
       clientEpoch[t] = epoch /\ clientSeq[t] = serverSeq[t] /\ ~replayPending[t]
  /\ UNCHANGED vars

Next ==
  \/ \E t \in Topics : ServerPublish(t)
  \/ DaemonRestart
  \/ \E t \in Topics : ClientApplyNextDelta(t)
  \/ \E t \in Topics : ClientDetectForwardGap(t)
  \/ \E t \in Topics : ClientSyncHelloReplay(t)
  \/ \E t \in Topics : ClientSyncHelloSnapshot(t)
  \/ \E peer \in PeerTiers : GrantDiscovery(peer)
  \/ RunHostScan
  \/ \E peer \in PeerTiers, p \in AllPaths : GrantExternalPath(peer, p)
  \/ \E k \in SecretKeys : KeychainSetSecret(k)
  \/ StdinSecretsSync
  \/ \E peer \in PeerTiers : MutateMaaS(peer)
  \/ \E peer \in PeerTiers, en \in BOOLEAN : SetComputerUse(peer, en)
  \/ \E ready \in BOOLEAN : SyncComputerUseEndpoint(ready)
  \/ RequestApproval
  \/ DeviceSignApproval
  \/ VerifyAndResume
  \/ RejectInvalidApproval
  \/ \E tier \in PeerTiers : SpawnSandboxedPTY(tier)
  \/ \E tier \in PeerTiers : SpawnHostShell(tier)
  \/ \E tier \in PeerTiers, lane \in PtyLanes : WritePTYStdin(tier, lane)
  \/ \E tier \in PeerTiers, lane \in PtyLanes : ResizePTY(tier, lane)
  \/ \E tier \in PeerTiers, lane \in PtyLanes : KillPTY(tier, lane)
  \/ \E lane \in PtyLanes, policyOk \in BOOLEAN : AgentReadOrWritePTY(lane, policyOk)
  \/ PairedListPTYs
  \/ \E auth \in BOOLEAN, targetOk \in BOOLEAN : AgentBrowserAction(auth, targetOk)
  \/ \E tier \in PeerTiers, p \in AllWorktreeTargets : WorktreeCreate(tier, p)
  \/ \E tier \in PeerTiers : WorktreeDelete(tier)
  \/ \E tier \in PeerTiers, r,p,c \in BOOLEAN : VerifiedMerge(tier,r,p,c)
  \/ \E tier \in PeerTiers : CoordinationSettingsOrResolve(tier)
  \/ \E tier \in PeerTiers : SetGuardianPolicy(tier)
  \/ \E ac \in GuardianActionClasses : GuardianTriage(ac)
  \/ \E tier \in PeerTiers, h \in HookHashes : TrustHookHash(tier, h)
  \/ \E h \in HookHashes : ExecuteHook(h)
  \/ \E k \in SecretKeys : IssueRelayLease(k)
  \/ \E caps \in SUBSET PluginCaps : PluginAutoApplyUpdate(caps)
  \/ \E tier \in PeerTiers : CompleteDagDependency(tier)
  \/ \E tier \in PeerTiers : ResolveDagGate(tier)
  \/ \E tier \in PeerTiers : DispatchDagTask(tier)
  \/ \E peer \in PeerTiers : SubmitA2uiAction(peer)
  \/ Quiescent

Fairness ==
  \A t \in Topics :
    /\ WF_vars(ClientApplyNextDelta(t))
    /\ WF_vars(ClientSyncHelloReplay(t))
    /\ WF_vars(ClientSyncHelloSnapshot(t))

Spec ==
  Init /\ [][Next]_vars /\ Fairness

CausalMonotonicity ==
  \A t \in Topics :
    (clientEpoch[t] = epoch) => (clientSeq[t] <= serverSeq[t])

EpochFencedCausalSync ==
  /\ \A t \in Topics : clientEpoch[t] <= epoch
  /\ \A t \in Topics : (clientEpoch[t] = epoch) => (clientSeq[t] <= serverSeq[t])
  /\ \A t \in Topics : replayPending[t] => (clientEpoch[t] < epoch \/ clientSeq[t] <= serverSeq[t])
  /\ (sessionsCreated => persistedSessions)

NoUnsignedApproval ==
  (runState = "resumed" \/ daemonStamped) =>
    (deviceSigned /\ nonceConsumed = nonceIssued /\ nonceConsumed > 0)

ProtectedPathsBlocked ==
  /\ (pathGrants \cap ProtectedPaths) = {}
  /\ (hostScanned => discoveryGranted)

NoSecretOverClefRPC ==
  clefRpcSecrets = {}

NoPlaintextSecretOnDisk ==
  /\ diskSecrets = {}
  /\ (ramSecrets \subseteq keychainSecrets)

TrustTierEnforcement ==
  /\ "paired_p2p" \notin pathGrantPeers
  /\ "paired_p2p" \notin maasPeers
  /\ "paired_p2p" \notin discoveryPeers
  /\ "paired_p2p" \notin computerUsePeers
  /\ "paired_p2p" \notin governanceMutationPeers
  /\ (CanAttachComputerUse(FALSE) => (computerUseEnabled /\ computerUseHostActive))

ComputerUseAdmissionGated ==
  /\ computerUseHostActive = computerUseObservedReady
  /\ ~CanAttachComputerUse(TRUE)
  /\ (CanAttachComputerUse(FALSE) <=> (computerUseEnabled /\ computerUseObservedReady))

PTYMutationLocalOnly ==
  /\ "paired_p2p" \notin ptyMutationPeers
  /\ ((sandboxedPtyActive \/ hostShellActive) => "local_ipc" \in ptyMutationPeers)

HostShellInvisibleToAgent ==
  /\ "host_shell" \notin agentPtyLanes
  /\ "host_shell" \notin pairedListedPtyLanes

BrowserAgentActionGated ==
  browserActionExecuted => (browserLastAuthorized /\ browserLastTargetAllowed)

WorktreeMutationLocalOnly ==
  /\ "paired_p2p" \notin worktreeMutationPeers
  /\ (activeWorktrees /= {} => "local_ipc" \in worktreeMutationPeers)

WorktreeInsideSandboxRoot ==
  /\ activeWorktrees \subseteq WorktreeRootPaths
  /\ (activeWorktrees \cap ProtectedPaths) = {}

GuardianSubordinateToKernel ==
  /\ guardianAllowedRedline = FALSE
  /\ "paired_p2p" \notin governanceMutationPeers

UntrustedHookNeverExecutes ==
  /\ hookExecutedHashes \subseteq hookTrustedHashes
  /\ "paired_p2p" \notin hookMutationPeers

ZeroSecretRelayIsolation ==
  agentEnvSecrets = {}

PluginAccessGrowthBlocked ==
  pluginAutoAppliedGrowth = FALSE

PTYWriteStdinGuarded ==
  agentPtyWriteExecuted => (agentPtyWritePolicyApproved /\ "host_shell" \notin agentPtyLanes)

DAGDependenciesAndGatesEnforced ==
  /\ (dagTaskDispatched => (dagDepCompleted /\ dagGateResolved))
  /\ "paired_p2p" \notin dagMutationPeers

EventualSync ==
  \A t \in Topics :
    (clientEpoch[t] /= epoch \/ clientSeq[t] < serverSeq[t] \/ replayPending[t])
      ~> (clientEpoch[t] = epoch /\ clientSeq[t] = serverSeq[t] /\ ~replayPending[t])
=========================================================================
