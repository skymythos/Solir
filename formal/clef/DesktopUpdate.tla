---- MODULE DesktopUpdate ----
EXTENDS Naturals, Sequences, TLC

CONSTANT Upgrades
VARIABLES phase, host, desktop, chain, candidate, peer, attempts, task, extra, receipt, offer
lineage == <<host, desktop, chain>>
work == <<task, extra>>
vars == <<offer, phase, lineage, candidate, peer, attempts, work, receipt>>

Edge(src, dst, signed) == [src |-> src, dst |-> dst, signed |-> signed]
SignedStep(edge, src) == edge.signed /\ edge.src = src /\ edge.dst = src + 1
Verified(origin, proofs) ==
    /\ origin + Len(proofs) = desktop
    /\ \A i \in 1..Len(proofs) : SignedStep(proofs[i], origin + i - 1)

Ready == phase \in {"idle", "resumed", "rejected"}
Stopped == phase \in {"expired", "closed"}
Alive == ~Stopped /\ phase # "retired"
Sealed == phase \in {"sealed", "retired"}
Quiet == task = "done" /\ extra # "active"
Updating == phase \in {"checking", "installed", "waiting"}
Promoting == phase \in {"probing", "sealed", "retired"}

Init == /\ offer = "none"
        /\ phase = "idle" /\ host = 0 /\ desktop = 0 /\ chain = <<>>
        /\ peer = "original" /\ attempts = 0 /\ candidate = Edge(0, 0, FALSE)
        /\ task = "pending" /\ extra = "available" /\ receipt = "none"

Request == /\ Ready /\ offer = "none" /\ desktop < Upgrades /\ attempts < Upgrades + 1
           /\ offer' = "fetching" /\ attempts' = attempts + 1
           /\ candidate' \in {Edge(desktop, desktop + 1, TRUE),
                             Edge(desktop, desktop + 1, FALSE),
                             Edge(desktop, desktop, TRUE),
                             Edge(desktop + 1, desktop + 2, TRUE)}
           /\ UNCHANGED <<phase, lineage, peer, work, receipt>>

Prepare == /\ offer = "fetching" /\ SignedStep(candidate, desktop)
           /\ offer' = "ready"
           /\ UNCHANGED <<phase, lineage, candidate, peer, attempts, work, receipt>>

Discard == /\ offer \in {"fetching", "ready", "visible"}
           /\ offer' = "none"
           /\ UNCHANGED <<phase, lineage, candidate, peer, attempts, work, receipt>>

Present == /\ Ready /\ offer \in {"ready", "visible"}
           /\ offer' = IF offer = "ready" THEN "visible" ELSE "ready"
           /\ UNCHANGED <<phase, lineage, candidate, peer, attempts, work, receipt>>

Confirm == /\ Ready /\ offer = "visible" /\ SignedStep(candidate, desktop)
           /\ phase' = "checking" /\ offer' = "confirmed"
           /\ UNCHANGED <<lineage, candidate, peer, attempts, work, receipt>>

Reject == /\ phase = "checking" /\ offer' = "none"
          /\ phase' = "rejected"
          /\ UNCHANGED <<lineage, candidate, peer, attempts, work, receipt>>

Install == /\ phase = "checking" /\ SignedStep(candidate, desktop)
           /\ offer = "confirmed" /\ offer' = "none"
           /\ phase' = "installed" /\ desktop' = candidate.dst
           /\ chain' = Append(chain, candidate)
           /\ UNCHANGED <<host, candidate, peer, attempts, work, receipt>>

Detach == /\ phase = "installed" /\ phase' = "waiting"
          /\ peer' \in {"successor", "original", "stranger", "wrongHost", "truncated", "late"}
          /\ UNCHANGED <<offer, lineage, candidate, attempts, work, receipt>>

Presented == IF peer = "truncated" THEN Tail(chain) ELSE chain
Origin == IF peer = "wrongHost" THEN host + 1 ELSE host
Authenticated == /\ peer \in {"successor", "wrongHost", "truncated"}
                 /\ Origin = host /\ Verified(Origin, Presented)

Refuse == /\ phase = "waiting" /\ ~Authenticated /\ peer # "late"
          /\ peer' = "successor"
          /\ UNCHANGED <<offer, phase, lineage, candidate, attempts, work, receipt>>

Attach == /\ phase = "waiting" /\ Authenticated /\ phase' = "resumed"
          /\ UNCHANGED <<offer, lineage, candidate, peer, attempts, work, receipt>>

Expire == /\ phase = "waiting" /\ phase' = "expired"
          /\ UNCHANGED <<offer, lineage, candidate, peer, attempts, work, receipt>>

Quit == /\ Ready /\ phase' = "closed"
        /\ UNCHANGED <<offer, lineage, candidate, peer, attempts, work, receipt>>

Resolve == /\ Ready /\ task = "pending" /\ task' = "running"
           /\ UNCHANGED <<offer, phase, lineage, candidate, peer, attempts, extra, receipt>>

Finish == /\ Alive /\ task = "running" /\ task' = "done"
          /\ UNCHANGED <<offer, phase, lineage, candidate, peer, attempts, extra, receipt>>

Admit == /\ Alive /\ ~Sealed /\ extra = "available" /\ extra' = "active"
         /\ UNCHANGED <<offer, phase, lineage, candidate, peer, attempts, task, receipt>>

Complete == /\ Alive /\ extra = "active" /\ extra' = "done"
            /\ UNCHANGED <<offer, phase, lineage, candidate, peer, attempts, task, receipt>>

Probe == /\ Ready /\ host < desktop /\ phase' = "probing"
         /\ UNCHANGED <<offer, lineage, candidate, peer, attempts, work, receipt>>

Busy == /\ phase = "probing" /\ ~Quiet /\ phase' = "resumed"
        /\ UNCHANGED <<offer, lineage, candidate, peer, attempts, work, receipt>>

Seal == /\ phase = "probing" /\ Quiet /\ phase' = "sealed"
        /\ receipt' \in {"stale", "current"}
        /\ UNCHANGED <<offer, lineage, candidate, peer, attempts, work>>

IgnoreLate == /\ phase = "sealed" /\ receipt = "stale" /\ receipt' = "current"
              /\ UNCHANGED <<offer, phase, lineage, candidate, peer, attempts, work>>

Retire == /\ phase = "sealed" /\ receipt = "current" /\ phase' = "retired"
          /\ UNCHANGED <<offer, lineage, candidate, peer, attempts, work, receipt>>

Rebind == /\ phase = "retired" /\ host' = desktop /\ chain' = <<>>
          /\ phase' = "idle" /\ peer' = "original" /\ receipt' = "none"
          /\ UNCHANGED <<offer, desktop, candidate, attempts, work>>

Maintain == Reject \/ Install \/ Detach \/ Refuse \/ Attach \/ Expire
            \/ Probe \/ Busy \/ Seal \/ IgnoreLate \/ Retire \/ Rebind
Next == Request \/ Prepare \/ Present \/ Confirm \/ Discard \/ Quit \/ Resolve \/ Finish \/ Admit \/ Complete \/ Maintain
        \/ (UNCHANGED vars /\ (Stopped \/ Ready))
Spec == Init /\ [][Next]_vars /\ WF_vars(Maintain)

ConfirmedInstall == [][desktop' # desktop => (offer = "confirmed" /\ SignedStep(candidate, desktop))]_vars
VerifiedOffer == offer \in {"ready", "visible", "confirmed"} => SignedStep(candidate, desktop)
Authorized == /\ host <= desktop /\ desktop <= Upgrades /\ Verified(host, chain)
              /\ (phase \in {"installed", "waiting", "resumed", "expired"} =>
                  Len(chain) > 0 /\ chain[Len(chain)].signed)
SameRuntime == /\ (phase = "resumed" => Alive /\ peer = "successor" /\ host < desktop)
               /\ (task # "done" => host = 0)
NoPrematureStop == ~Alive => Stopped \/ (phase = "retired" /\ Quiet /\ receipt = "current")
IdleOnly == /\ (Sealed => Quiet)
            /\ (Promoting => host < desktop /\ peer = "successor")
NoStaleAttach == [][(phase = "waiting" /\ phase' = "resumed") => peer = "successor"]_vars
NoRacingInstall == [][(Promoting => desktop' = desktop) /\ (Updating => host' = host)]_vars
ExclusiveHandoff == [][host' # host => (phase = "retired" /\ Quiet /\ host' = desktop)]_vars
NoWorkLoss == [][(Updating /\ phase' # phase) => UNCHANGED work]_vars
Settles == (phase = "installed") ~> (phase \in {"resumed", "expired"})
Rollover == (Ready /\ Quiet /\ host < desktop) ~> (host = desktop \/ Stopped \/ ~Quiet)
Latest == Sealed ~> (phase = "idle" /\ host = desktop)
====
