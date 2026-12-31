------------------------ MODULE ProjectAttention ------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES mode, view, run, phase, sent, answered
vars == <<mode, view, run, phase, sent, answered>>
Workers == {"Docs", "API"}
Views == Workers \cup {"Main", "Away"}
Modes == {"important", "all", "off"}
Events == {"reply", "approval", "done", "error"}
Sources == {"live", "snapshot", "secondary"}
Turns == 1..2
Init ==
  /\ mode = "important" /\ view = "Main"
  /\ run = [w \in Workers |-> 1] /\ phase = [w \in Workers |-> "working"]
  /\ sent = FALSE /\ answered = "none"
Configure(m) ==
  /\ mode' = m /\ sent' = FALSE /\ UNCHANGED <<view, run, phase, answered>>
Visit(v) ==
  /\ view' = v /\ sent' = FALSE /\ UNCHANGED <<mode, run, phase, answered>>
Deliver(w, event, source) ==
  /\ (phase[w] = "working" \/ phase[w] = event)
  /\ phase' = [phase EXCEPT ![w] = event]
  /\ sent' = ((source = "live" \/ Fault = source)
              /\ (view = "Away" \/ Fault = "visible")
              /\ (phase[w] # event \/ Fault = "duplicate")
              /\ (mode # "off" \/ Fault = "muted")
              /\ (mode = "all" \/ event # "done" \/ Fault = "noisy"))
  /\ answered' = "none" /\ UNCHANGED <<run, mode, view>>
Answer(w, r, matching) ==
  /\ (phase[w] = "reply" \/ (Fault = "grant" /\ phase[w] = "approval"))
  /\ (r = run[w] \/ Fault = "late")
  /\ (view = w \/ Fault = "sibling")
  /\ (matching \/ Fault = "request")
  /\ phase' = IF Fault = "cascade" THEN [v \in Workers |-> "working"]
              ELSE [phase EXCEPT ![w] = "working"]
  /\ answered' = w
  /\ sent' = FALSE /\ UNCHANGED <<mode, view, run>>
Resume(w) ==
  /\ phase[w] # "working" /\ run[w] = 1
  /\ phase' = [phase EXCEPT ![w] = "working"]
  /\ run' = [run EXCEPT ![w] = 2]
  /\ sent' = FALSE /\ answered' = "none" /\ UNCHANGED <<mode, view>>
Next ==
  \/ \E m \in Modes : Configure(m)
  \/ \E v \in Views : Visit(v)
  \/ \E w \in Workers :
       \/ Resume(w)
       \/ \E event \in Events, source \in Sources : Deliver(w, event, source)
       \/ \E r \in Turns, match \in BOOLEAN : Answer(w, r, match)
Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ mode \in Modes /\ view \in Views /\ sent \in BOOLEAN /\ answered \in Workers \cup {"none"}
  /\ run \in [Workers -> Turns] /\ phase \in [Workers -> Events \cup {"working"}]
Count == Cardinality({w \in Workers : phase[w] = "working" \/ (Fault = "count" /\ phase[w] = "reply")})
Running == Count = Cardinality({w \in Workers : phase[w] \notin Events})
Required(w, e, src) ==
  /\ src = "live" /\ view = "Away" /\ phase[w] # e
  /\ (mode = "all" \/ (mode = "important" /\ e # "done"))
Quiet == [][\A w \in Workers, e \in Events, src \in Sources :
  Deliver(w, e, src) => sent' = Required(w, e, src)]_vars
Bound == [][\A w \in Workers, r \in Turns, match \in BOOLEAN :
  Answer(w, r, match) => (phase[w] = "reply" /\ view = w /\ run[w] = r /\ match)]_vars
Sibling == [][\A w \in Workers : phase[w] = "approval" /\ run[w] = run'[w] => phase'[w] = "approval"]_vars
ReachMixed == ~(phase["Docs"] = "reply" /\ phase["API"] = "approval" /\ Count = 0)
ReachSecond == ~(phase["Docs"] = "reply" /\ run["Docs"] = 2 /\ view = "Docs")
ReachAlert == ~(sent /\ mode = "important" /\ phase["Docs"] = "reply" /\ view = "Away")
ReachAll == ~(sent /\ mode = "all" /\ phase["API"] = "done" /\ phase["Docs"] = "working")
ReachAnswer == ~(answered = "Docs" /\ view = "Docs" /\ run["Docs"] = 2 /\ phase["Docs"] = "working" /\ phase["API"] = "approval")
========================================================================
