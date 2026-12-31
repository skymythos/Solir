----------------------------- MODULE ProjectWake -----------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES phase, live, effects, online, restarted, journal, reports
vars == <<phase, live, effects, online, restarted, journal, reports>>
SameFacts == UNCHANGED <<live, effects, online, restarted, journal, reports>>
Terminal == {"settled", "obsolete", "held", "resolved"}

Init ==
  /\ phase = "working"
  /\ live = TRUE
  /\ effects = 0
  /\ online = TRUE
  /\ restarted = FALSE
  /\ journal = "none"
  /\ reports = 0

Complete ==
  /\ phase = "working"
  /\ phase' = IF Fault = "gap" THEN "volatile" ELSE "pending"
  /\ SameFacts

Persist ==
  /\ phase = "volatile"
  /\ phase' = "pending"
  /\ SameFacts

Claim ==
  /\ phase = "pending" /\ live
  /\ phase' = IF Fault = "pop" THEN "popped" ELSE "claimed"
  /\ SameFacts

RecordIntent ==
  /\ phase \in {"claimed", "popped"} /\ live
  /\ phase' = "dispatching"
  /\ SameFacts

Send ==
  /\ phase = "dispatching" /\ (live \/ Fault = "stale")
  /\ phase' = "sent"
  /\ effects' = effects + 1
  /\ UNCHANGED <<live, online, restarted, journal, reports>>

AwaitEvidence ==
  /\ phase = "sent"
  /\ phase' \in {"received", "inspect"}
  /\ SameFacts

Expire ==
  /\ ~live /\ phase \in {"pending", "claimed", "popped", "dispatching"}
  /\ phase' = "obsolete"
  /\ SameFacts

AppendNotice ==
  /\ phase \in {"received", "inspect"}
  /\ journal = "none" \/ Fault = "repeat"
  /\ journal' = IF phase = "received" /\ live THEN "received" ELSE "inspect"
  /\ reports' = reports + 1
  /\ phase' = "logged"
  /\ UNCHANGED <<live, effects, online, restarted>>

Settle ==
  /\ phase = "logged"
  /\ phase' = IF journal = "received" THEN "settled" ELSE "held"
  /\ SameFacts

Resolve(peer, stopped) ==
  /\ online /\ phase = "held"
  /\ peer = "local_ipc" /\ stopped
  /\ phase' = "resolved"
  /\ SameFacts

Invalidate ==
  /\ live /\ live' = FALSE
  /\ UNCHANGED <<phase, effects, online, restarted, journal, reports>>

Crash ==
  /\ online /\ online' = FALSE
  /\ phase' = IF phase \in {"volatile", "popped"} THEN "lost" ELSE phase
  /\ UNCHANGED <<live, effects, restarted, journal, reports>>

Boot ==
  /\ ~online /\ online' = TRUE
  /\ restarted' = TRUE
  /\ phase' = CASE phase \in Terminal \cup {"lost", "received"} -> phase
                 [] phase = "logged" -> IF Fault = "repeat" THEN journal ELSE phase
                 [] phase = "pending" /\ Fault = "stranded" -> "stranded"
                 [] phase = "sent" /\ Fault = "retry" -> "pending"
                 [] OTHER -> "inspect"
  /\ UNCHANGED <<live, effects, journal, reports>>

Advance ==
  /\ online
  /\ Complete \/ Persist \/ Claim \/ RecordIntent \/ Send \/ AwaitEvidence
     \/ Expire \/ AppendNotice \/ Settle

Next ==
  \/ Advance \/ Crash \/ Boot \/ Invalidate
  \/ \E peer \in {"local_ipc", "paired_p2p"}, stopped \in BOOLEAN : Resolve(peer, stopped)

Spec == Init /\ [][Next]_vars /\ WF_vars(Advance)

TypeOK ==
  /\ phase \in Terminal \cup {"working", "pending", "claimed", "dispatching", "sent",
                              "received", "inspect", "logged"}
  /\ <<live, online, restarted>> \in BOOLEAN \X BOOLEAN \X BOOLEAN
  /\ journal \in {"none", "received", "inspect"}
  /\ effects \in Nat /\ reports \in Nat
Tracked == phase # "lost"
Unique == effects <= 1 /\ reports <= 1
ReceiptBeforeSettlement ==
  /\ journal = "received" => effects = 1
  /\ phase = "settled" => journal = "received"
  /\ phase \in {"held", "resolved"} => journal = "inspect"
  /\ phase = "inspect" => journal # "received"
NoLateEffect == [][effects' > effects => live /\ phase = "dispatching"]_vars
NoBlindReplay == [][restarted => effects' = effects]_vars
Progress == (<>[]online) => <>(phase \in Terminal)

ReachReceipt == phase # "settled"
ReachUnknown == ~(phase = "held" /\ restarted /\ effects = 1)
ReachLogGap == ~(phase = "logged" /\ ~online)
=============================================================================
