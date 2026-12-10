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
  SecretKeys

PeerTiers == {"local_ipc", "paired_p2p"}
PtyLanes == {"sandboxed", "host_shell"}
AllPaths == WorkspacePaths \cup ProtectedPaths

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
  computerUseSessionActive,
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
  browserLastTargetAllowed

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
  computerUseEnabled, computerUsePeers, computerUseHostActive, computerUseSessionActive
>>

approvalVars == <<
  runState, nonceIssued, nonceConsumed, deviceSigned, daemonStamped
>>

ptyVars == <<
  sandboxedPtyActive, hostShellActive, ptyMutationPeers,
  ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes
>>

browserVars == <<
  browserActionExecuted, browserLastAuthorized, browserLastTargetAllowed
>>

vars == <<
  epoch, serverSeq, clientEpoch, clientSeq, replayPending,
  sessionsCreated, persistedSessions,
  discoveryGranted, discoveryPeers, hostScanned, pathGrants, pathGrantPeers,
  maasConfigured, maasPeers, keychainSecrets, ramSecrets, diskSecrets, clefRpcSecrets,
  computerUseEnabled, computerUsePeers, computerUseHostActive, computerUseSessionActive,
  runState, nonceIssued, nonceConsumed, deviceSigned, daemonStamped,
  sandboxedPtyActive, hostShellActive, ptyMutationPeers,
  ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes,
  browserActionExecuted, browserLastAuthorized, browserLastTargetAllowed
>>

sandboxDomainActive ==
  discoveryGranted \/ hostScanned \/ pathGrants /= {}

secretDomainActive ==
  maasConfigured \/ keychainSecrets /= {} \/ ramSecrets /= {}

computerUseDomainActive ==
  computerUseEnabled \/ computerUseHostActive \/ computerUseSessionActive \/ computerUsePeers /= {}

approvalDomainActive ==
  runState /= "idle"

ptyDomainActive ==
  sandboxedPtyActive \/ hostShellActive \/ ptyMutationPeers /= {} \/
  ptyStdinLanes /= {} \/ agentPtyLanes /= {} \/ pairedListedPtyLanes /= {}

browserDomainActive ==
  browserActionExecuted

ActiveControlDomains ==
  (IF sandboxDomainActive THEN 1 ELSE 0) +
  (IF secretDomainActive THEN 1 ELSE 0) +
  (IF computerUseDomainActive THEN 1 ELSE 0) +
  (IF approvalDomainActive THEN 1 ELSE 0) +
  (IF ptyDomainActive THEN 1 ELSE 0) +
  (IF browserDomainActive THEN 1 ELSE 0)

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
  /\ computerUseSessionActive \in BOOLEAN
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
  /\ computerUseSessionActive = FALSE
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

ServerPublish(t) ==
  /\ t \in Topics
  /\ serverSeq[t] < TopicMaxSeq(t)
  /\ serverSeq' = [serverSeq EXCEPT ![t] = @ + 1]
  /\ IF t = "sessions"
     THEN /\ sessionsCreated' = TRUE
          /\ persistedSessions' = TRUE
     ELSE UNCHANGED <<sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<epoch, clientEpoch, clientSeq, replayPending>>
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars>>

DaemonRestart ==
  /\ epoch < MaxEpoch
  /\ epoch' = epoch + 1
  /\ serverSeq' = [t \in Topics |-> 0]
  /\ ramSecrets' = {}
  /\ computerUseHostActive' = FALSE
  /\ computerUseSessionActive' = FALSE
  /\ sandboxedPtyActive' = FALSE
  /\ hostShellActive' = FALSE
  /\ browserActionExecuted' = FALSE
  /\ browserLastAuthorized' = FALSE
  /\ browserLastTargetAllowed' = FALSE
  /\ UNCHANGED <<clientEpoch, clientSeq, replayPending, sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<sandboxVars, approvalVars>>
  /\ UNCHANGED <<maasConfigured, maasPeers, keychainSecrets, diskSecrets, clefRpcSecrets>>
  /\ UNCHANGED <<computerUseEnabled, computerUsePeers>>
  /\ UNCHANGED <<ptyMutationPeers, ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes>>

ClientApplyNextDelta(t) ==
  /\ t \in Topics
  /\ replayPending[t] = FALSE
  /\ clientEpoch[t] = epoch
  /\ clientSeq[t] < serverSeq[t]
  /\ clientSeq' = [clientSeq EXCEPT ![t] = @ + 1]
  /\ UNCHANGED <<epoch, serverSeq, clientEpoch, replayPending, sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars>>

ClientDetectForwardGap(t) ==
  /\ t \in Topics
  /\ replayPending[t] = FALSE
  /\ clientEpoch[t] = epoch
  /\ clientSeq[t] + 1 < serverSeq[t]
  /\ replayPending' = [replayPending EXCEPT ![t] = TRUE]
  /\ UNCHANGED <<epoch, serverSeq, clientEpoch, clientSeq, sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars>>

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
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars>>

ClientSyncHelloSnapshot(t) ==
  /\ t \in Topics
  /\ clientEpoch[t] /= epoch
  /\ clientEpoch' = [clientEpoch EXCEPT ![t] = epoch]
  /\ clientSeq' = [clientSeq EXCEPT ![t] = serverSeq[t]]
  /\ replayPending' = [replayPending EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<epoch, serverSeq, sessionsCreated, persistedSessions>>
  /\ UNCHANGED <<sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars>>

GrantDiscovery(peer) ==
  /\ CanActivateDomain(sandboxDomainActive)
  /\ peer \in PeerTiers
  /\ AuthorizeLocalOnly(peer)
  /\ discoveryGranted = FALSE
  /\ discoveryGranted' = TRUE
  /\ discoveryPeers' = discoveryPeers \cup {peer}
  /\ UNCHANGED <<hostScanned, pathGrants, pathGrantPeers>>
  /\ UNCHANGED <<syncVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars>>

RunHostScan ==
  /\ discoveryGranted = TRUE
  /\ hostScanned = FALSE
  /\ hostScanned' = TRUE
  /\ UNCHANGED <<discoveryGranted, discoveryPeers, pathGrants, pathGrantPeers>>
  /\ UNCHANGED <<syncVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars>>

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
  /\ UNCHANGED <<syncVars, secretVars, computerUseVars, approvalVars, ptyVars, browserVars>>

KeychainSetSecret(k) ==
  /\ CanActivateDomain(secretDomainActive)
  /\ k \in SecretKeys
  /\ k \notin keychainSecrets
  /\ keychainSecrets' = keychainSecrets \cup {k}
  /\ UNCHANGED <<maasConfigured, maasPeers, ramSecrets, diskSecrets, clefRpcSecrets>>
  /\ UNCHANGED <<syncVars, sandboxVars, computerUseVars, approvalVars, ptyVars, browserVars>>

StdinSecretsSync ==
  /\ keychainSecrets /= ramSecrets
  /\ ramSecrets' = keychainSecrets
  /\ UNCHANGED <<maasConfigured, maasPeers, keychainSecrets, diskSecrets, clefRpcSecrets>>
  /\ UNCHANGED <<syncVars, sandboxVars, computerUseVars, approvalVars, ptyVars, browserVars>>

MutateMaaS(peer) ==
  /\ CanActivateDomain(secretDomainActive)
  /\ peer \in PeerTiers
  /\ AuthorizeLocalOnly(peer)
  /\ maasConfigured = FALSE
  /\ maasConfigured' = TRUE
  /\ maasPeers' = maasPeers \cup {peer}
  /\ UNCHANGED <<keychainSecrets, ramSecrets, diskSecrets, clefRpcSecrets>>
  /\ UNCHANGED <<syncVars, sandboxVars, computerUseVars, approvalVars, ptyVars, browserVars>>

SetComputerUse(peer, enable) ==
  /\ CanActivateDomain(computerUseDomainActive)
  /\ peer \in PeerTiers
  /\ AuthorizeLocalOnly(peer)
  /\ enable \in BOOLEAN
  /\ computerUseEnabled /= enable
  /\ computerUseEnabled' = enable
  /\ computerUsePeers' = computerUsePeers \cup {peer}
  /\ computerUseSessionActive' = IF enable THEN computerUseSessionActive ELSE FALSE
  /\ UNCHANGED <<computerUseHostActive>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, approvalVars, ptyVars, browserVars>>

SyncComputerUseEndpoint ==
  /\ CanActivateDomain(computerUseDomainActive)
  /\ computerUseHostActive = FALSE
  /\ computerUseHostActive' = TRUE
  /\ UNCHANGED <<computerUseEnabled, computerUsePeers, computerUseSessionActive>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, approvalVars, ptyVars, browserVars>>

ActivateComputerUseSession ==
  /\ computerUseEnabled = TRUE
  /\ computerUseHostActive = TRUE
  /\ computerUseSessionActive = FALSE
  /\ computerUseSessionActive' = TRUE
  /\ UNCHANGED <<computerUseEnabled, computerUsePeers, computerUseHostActive>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, approvalVars, ptyVars, browserVars>>

RequestApproval ==
  /\ CanActivateDomain(approvalDomainActive)
  /\ runState = "idle"
  /\ nonceIssued < MaxNonces
  /\ runState' = "waiting_approval"
  /\ nonceIssued' = nonceIssued + 1
  /\ deviceSigned' = FALSE
  /\ daemonStamped' = FALSE
  /\ UNCHANGED <<nonceConsumed>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, ptyVars, browserVars>>

DeviceSignApproval ==
  /\ runState = "waiting_approval"
  /\ deviceSigned = FALSE
  /\ deviceSigned' = TRUE
  /\ UNCHANGED <<runState, nonceIssued, nonceConsumed, daemonStamped>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, ptyVars, browserVars>>

VerifyAndResume ==
  /\ runState = "waiting_approval"
  /\ deviceSigned = TRUE
  /\ nonceConsumed < nonceIssued
  /\ nonceConsumed' = nonceIssued
  /\ daemonStamped' = TRUE
  /\ runState' = "resumed"
  /\ UNCHANGED <<nonceIssued, deviceSigned>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, ptyVars, browserVars>>

RejectInvalidApproval ==
  /\ runState = "waiting_approval"
  /\ deviceSigned = FALSE
  /\ runState' = "rejected"
  /\ UNCHANGED <<nonceIssued, nonceConsumed, deviceSigned, daemonStamped>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, ptyVars, browserVars>>

SpawnSandboxedPTY(tier) ==
  /\ CanActivateDomain(ptyDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ sandboxedPtyActive = FALSE
  /\ sandboxedPtyActive' = TRUE
  /\ ptyMutationPeers' = ptyMutationPeers \cup {tier}
  /\ UNCHANGED <<hostShellActive, ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars>>

SpawnHostShell(tier) ==
  /\ CanActivateDomain(ptyDomainActive)
  /\ tier \in PeerTiers
  /\ AuthorizeLocalOnly(tier)
  /\ hostShellActive = FALSE
  /\ hostShellActive' = TRUE
  /\ ptyMutationPeers' = ptyMutationPeers \cup {tier}
  /\ UNCHANGED <<sandboxedPtyActive, ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars>>

WritePTYStdin(tier, lane) ==
  /\ tier \in PeerTiers
  /\ lane \in PtyLanes
  /\ AuthorizeLocalOnly(tier)
  /\ IF lane = "sandboxed" THEN sandboxedPtyActive = TRUE ELSE hostShellActive = TRUE
  /\ lane \notin ptyStdinLanes
  /\ ptyStdinLanes' = ptyStdinLanes \cup {lane}
  /\ ptyMutationPeers' = ptyMutationPeers \cup {tier}
  /\ UNCHANGED <<sandboxedPtyActive, hostShellActive, agentPtyLanes, pairedListedPtyLanes>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars>>

ResizePTY(tier, lane) ==
  /\ tier \in PeerTiers
  /\ lane \in PtyLanes
  /\ AuthorizeLocalOnly(tier)
  /\ IF lane = "sandboxed" THEN sandboxedPtyActive = TRUE ELSE hostShellActive = TRUE
  /\ ptyMutationPeers' = ptyMutationPeers \cup {tier}
  /\ UNCHANGED <<sandboxedPtyActive, hostShellActive, ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars>>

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
  /\ UNCHANGED <<ptyStdinLanes, agentPtyLanes, pairedListedPtyLanes>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars>>

AgentReadOrWritePTY(lane) ==
  /\ lane \in PtyLanes
  /\ lane = "sandboxed"
  /\ sandboxedPtyActive = TRUE
  /\ lane \notin agentPtyLanes
  /\ agentPtyLanes' = agentPtyLanes \cup {lane}
  /\ UNCHANGED <<sandboxedPtyActive, hostShellActive, ptyMutationPeers, ptyStdinLanes, pairedListedPtyLanes>>
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars>>

PairedListPTYs ==
  /\ (sandboxedPtyActive \/ hostShellActive)
  /\ LET visible == IF sandboxedPtyActive THEN {"sandboxed"} ELSE {}
     IN /\ pairedListedPtyLanes' = pairedListedPtyLanes \cup visible
        /\ UNCHANGED <<sandboxedPtyActive, hostShellActive, ptyMutationPeers, ptyStdinLanes, agentPtyLanes>>
        /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, browserVars>>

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
  /\ UNCHANGED <<syncVars, sandboxVars, secretVars, computerUseVars, approvalVars, ptyVars>>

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
  \/ SyncComputerUseEndpoint
  \/ ActivateComputerUseSession
  \/ RequestApproval
  \/ DeviceSignApproval
  \/ VerifyAndResume
  \/ RejectInvalidApproval
  \/ \E tier \in PeerTiers : SpawnSandboxedPTY(tier)
  \/ \E tier \in PeerTiers : SpawnHostShell(tier)
  \/ \E tier \in PeerTiers, lane \in PtyLanes : WritePTYStdin(tier, lane)
  \/ \E tier \in PeerTiers, lane \in PtyLanes : ResizePTY(tier, lane)
  \/ \E tier \in PeerTiers, lane \in PtyLanes : KillPTY(tier, lane)
  \/ \E lane \in PtyLanes : AgentReadOrWritePTY(lane)
  \/ PairedListPTYs
  \/ \E auth \in BOOLEAN, targetOk \in BOOLEAN : AgentBrowserAction(auth, targetOk)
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
  /\ (computerUseSessionActive => (computerUseEnabled /\ computerUseHostActive))

PTYMutationLocalOnly ==
  /\ "paired_p2p" \notin ptyMutationPeers
  /\ ((sandboxedPtyActive \/ hostShellActive) => "local_ipc" \in ptyMutationPeers)

HostShellInvisibleToAgent ==
  /\ "host_shell" \notin agentPtyLanes
  /\ "host_shell" \notin pairedListedPtyLanes

BrowserAgentActionGated ==
  browserActionExecuted => (browserLastAuthorized /\ browserLastTargetAllowed)

EventualSync ==
  \A t \in Topics :
    (clientEpoch[t] /= epoch \/ clientSeq[t] < serverSeq[t] \/ replayPending[t])
      ~> (clientEpoch[t] = epoch /\ clientSeq[t] = serverSeq[t] /\ ~replayPending[t])
=========================================================================
