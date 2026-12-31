import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FAULTS = {
    "ProjectDecision": {
        "LocalSave": ("peer", "conflict"),
        "OptIn": ("disabled", "manual"),
        "Independent": ("steer",),
        "Eligible": ("parent", "busy", "scope", "version", "child", "revision", "foreign",
                     "abstain", "unknown", "revoked", "credential"),
        "Authority": ("widen",),
        "Final": ("replay",),
        "Settles": ("stall",),
    },
    "ProjectRepair": {
        "EnabledOnly": ("unscheduled",),
        "OptedIn": ("watch", "shadow"),
        "NoRestoredGrant": ("restore",),
        "LocalOnly": ("push", "grant"),
        "Once": ("headBudget", "perThread"),
        "Rechecked": ("skipRead",),
        "Bound": ("early", "thread", "head", "event", "budget", "stopped", "revoked",
                  "credential", "dirty", "pr", "project", "scope", "resolved", "busy", "policy"),
        "Durable": ("volatile",),
    },
    "ProjectModels": {
        "Published": ("stale", "storage"),
        "Stable": ("retarget",),
        "Matching": ("omit", "new", "manual"),
        "Isolated": ("task", "reviewed", "resume", "provider", "project"),
    },
    "ProjectAttention": {
        "Running": ("count",),
        "Quiet": ("duplicate", "snapshot", "secondary", "muted", "visible", "noisy"),
        "Bound": ("late", "sibling", "request", "grant"),
        "Sibling": ("cascade",),
    },
    "ProjectEntry": {
        "Authorized": ("failed",),
        "Revoked": ("late", "refresh", "offer"),
        "Scoped": ("otherProject", "otherTab"),
        "Once": ("replay",),
    },
    "ProjectResolution": {
        "Scoped": ("carry",),
        "Guarded": ("hide", "lost", "rebind"),
        "Durable": ("storage",),
        "Monotone": ("rollback",),
        "Recovery": ("forget",),
    },
    "ProjectInputs": {
        "Original": ("origin",),
        "Atomic": ("expose",),
        "Scoped": ("cross",),
        "Complete": ("short", "replay"),
        "Abandon": ("erase",),
        "Compare": ("clobber",),
        "ReadOnly": ("worker",),
        "Exact": ("stale",),
        "SafeRemove": ("delete",),
    },
    "ProjectOverview": {
        "Attention": ("mask",),
        "Qualified": ("draft", "approved"),
        "Sound": ("partial", "early", "forget"),
        "Fresh": ("late",),
        "ReadOnly": ("touch",),
        "Isolated": ("reuse",),
    },
    "ProjectJourney": {
        "StableChild": ("rekey",),
        "RunningCount": ("wait", "hidden", "history"),
        "Scoped": ("mix", "foreign"),
        "Authorized": ("chat", "guest", "sibling", "stale", "replace", "substitute"),
        "NoReprompt": ("reprompt",),
        "Once": ("replay",),
        "CurrentMark": ("oldMark",),
        "Independent": ("cancel",),
        "DraftIsolation": ("erase", "steer"),
        "NoOverwrite": ("overwrite",),
        "Snapshot": ("oldContext",),
        "FinalDecision": ("duplicate",),
        "HonorDenial": ("invert",),
        "WorkerIsolation": ("cascade",),
        "Settles": ("stall",),
    },
    "ProjectMode": {
        "SuggestFirst": ("bypass",),
        "KeepWorkspace": ("promoteRoot",),
        "FreshWrite": ("overwrite",),
        "Independent": ("reset", "promote"),
        "Monotone": ("late",),
        "Explicit": ("implicit",),
        "Authorized": ("manual", "stale", "unreviewed"),
        "PreserveDraft": ("elevate",),
    },
    "ProjectWake": {
        "Tracked": ("gap", "pop"),
        "NoBlindReplay": ("retry",),
        "NoLateEffect": ("stale",),
        "Unique": ("repeat",),
        "Progress": ("stranded",),
    },
    "ProjectSlots": {
        "Admission": ("snapshot",),
        "NoDuplicate": ("duplicate", "key"),
        "LocalPolicy": ("paired",),
        "FreshPolicy": ("oldPolicy",),
        "ValidBatch": ("mixed",),
    },
    "ProjectBatch": {
        "Conserved": ("refund", "forget"),
        "BoundedGrant": ("raise", "refund", "forget"),
        "LaunchLimit": ("lateShrink",),
        "OnlyUnsentRefund": ("refund",),
        "OriginalReceipt": ("latest",),
    },
    "ProjectRecovery": {
        "Reoffer": ("accepted", "changed", "blind"),
        "Held": ("drop",),
        "Coherent": ("split",),
        "Receipt": ("assume",),
        "MustRecover": ("consume",),
    },
    "ProjectFlow": {
        "Metered": ("empty",),
        "ReadBeforeRetry": ("unread",),
        "FinalGate": ("unchecked", "shrunken"),
        "SlotOwned": ("early",),
        "GoodDelivery": ("replace",),
    },
    "ProjectPermission": {
        "Scoped": ("switch", "unverified", "spoof"),
        "NoReprompt": ("reprompt", "redispatch"),
        "FreshRecord": ("late",),
        "CurrentRun": ("stale",),
        "Settles": ("stall",),
    },
    "ProjectConfirmation": {
        "Fresh": ("late", "retain"),
        "ConfirmCurrent": ("wrongView",),
        "Recheck": ("commitOnly", "stale"),
        "AtMostOnce": ("replay",),
    },
    "ProjectEvidence": {
        "Sound": ("empty", "oldrun", "missing", "mix", "vacuous", "rerun", "name", "oldci"),
        "Current": ("late",),
        "PerReader": ("shared",),
    },
    "ProjectRouting": {
        "BoundRoles": ("switch",),
        "OnlyEdits": ("promote", "empty"),
        "Evidence": ("missing", "unpatched", "dirty"),
        "KeepReaders": ("omit",),
        "MixedReady": ("direct",),
    },
    "ProjectReply": {
        "CurrentOnly": ("edit", "previous"),
        "OfferReply": ("blocked",),
        "AppendOnce": ("again",),
        "OpenView": ("closed",),
    },
    "ProjectSession": {
        "SingleWinner": ("split",),
        "CurrentAnswer": ("outdated",),
        "Exclusive": ("parallel",),
        "CancelFirst": ("cancel",),
    },
    "ProjectReports": {
        "Retained": ("forget",),
        "ApprovalVisible": ("hide",),
        "OneNotice": ("repeat",),
        "Recorded": ("early",),
        "EventuallyRecorded": ("starve",),
    },
}
WITNESSES = {
    "ProjectDecision": ("ReachShadow", "ReachSelection", "ReachConflict", "ReachBusy",
                        "ReachCancelled", "ReachManual"),
    "ProjectRepair": ("ReachRepair", "ReachNotice", "ReachStale", "ReachRecovery", "ReachDuplicate",
                      "ReachReviewFirst", "ReachShadowReview", "ReachOtherThread"),
    "ProjectModels": ("ReachAutomatic", "ReachReset", "ReachConflict", "ReachFailed", "ReachResume"),
    "ProjectAttention": ("ReachMixed", "ReachSecond", "ReachAlert", "ReachAll", "ReachAnswer"),
    "ProjectEntry": ("ReachCreate", "ReachRefresh", "ReachOffer", "ReachTransfer", "ReachFailure"),
    "ProjectResolution": ("ReachTwo", "ReachStale", "ReachReopen", "ReachResume",
                          "ReachRestore"),
    "ProjectInputs": ("ReachRace", "ReachReplace", "ReachCancel", "ReachLate",
                      "ReachRemove", "ReachStale"),
    "ProjectOverview": ("ReachMerge", "ReachReset", "ReachQueue", "ReachAuto",
                        "ReachReview", "ReachWeek", "ReachStale"),
    "ProjectJourney": ("ReachPrimary", "ReachAuto", "ReachFull", "ReachReplace",
                       "ReachRejected", "ReachSave", "ReachReopen", "ReachSteer", "ReachStop"),
    "ProjectMode": ("ReachAuto", "ReachManual", "ReachReset", "ReachConflict", "ReachDraft"),
    "ProjectWake": ("ReachReceipt", "ReachUnknown", "ReachLogGap"),
    "ProjectSlots": ("ReachTwo", "ReachShrink", "ReachBatch"),
    "ProjectBatch": ("ReachFast", "ReachInspect", "ReachLateChange", "ReachClosedReceipt", "ReachCanceledQueue"),
    "ProjectRecovery": ("ReachOffer", "ReachHold", "ReachRepair"),
    "ProjectFlow": ("ReachCombo", "ReachRepairs", "ReachUnread"),
    "ProjectPermission": ("ReachAuto", "ReachFull", "ReachDispatch", "ReachUnbound", "ReachRevoked", "ReachFinalCheck"),
    "ProjectConfirmation": ("ReachMerge", "ReachReplaced", "ReachLate", "ReachDrift"),
    "ProjectEvidence": ("ReachBoth", "ReachMixed", "ReachCurrent"),
    "ProjectRouting": ("ReachDirect", "ReachCard", "ReachResearch", "ReachMissing"),
    "ProjectReply": ("ReachDraft", "ReachReturn", "ReachHold"),
    "ProjectSession": ("ReachRivals", "ReachStop"),
    "ProjectReports": ("ReachDeferred", "ReachBoth"),
}
LIVENESS = {"Settles", "Progress", "PerReader", "EventuallyRecorded"}


def check(jar, model, config, expected=None):
    with tempfile.TemporaryDirectory(prefix="solir-project-tlc-") as directory:
        source = model + ".tla"
        settings = model + ".cfg"
        shutil.copyfile(ROOT / source, Path(directory) / source)
        (Path(directory) / settings).write_text(config, encoding="utf-8")
        command = ["java", "-XX:+UseParallelGC", "-cp", str(jar), "tlc2.TLC",
                   "-workers", "1", "-config", settings, source]
        if expected is None:
            subprocess.run(command, cwd=directory, check=True)
            return
        result = subprocess.run(command, cwd=directory, text=True,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    code, diagnostic = expected
    first = next((line for line in result.stdout.splitlines() if line.startswith("Error:")), "")
    if result.returncode != code or not first.startswith("Error: " + diagnostic):
        raise SystemExit(f"{model} expected {code} {diagnostic}, got {result.returncode}\n{result.stdout}")


def probe(jar, model, fault, name, kind):
    config = f'SPECIFICATION Spec\nCONSTANT Fault = "{fault}"\n{kind} {name}\n'
    if kind == "INVARIANT":
        expected = (12, f"Invariant {name} is violated")
    elif name in LIVENESS:
        expected = (13, "Temporal properties were violated.")
    else:
        expected = (13, f"Action property {name} is violated.")
    check(jar, model, config, expected)
    print(f"{model} {fault} reproduced {name}", flush=True)


def run_probes(jar, model, config):
    kinds = {}
    for line in config.splitlines():
        if line.startswith(("INVARIANT", "PROPERT")):
            declaration, *names = line.split()
            for name in names:
                kinds[name] = declaration.removesuffix("S").replace("PROPERTIE", "PROPERTY")
    for name, faults in FAULTS[model].items():
        for fault in faults:
            probe(jar, model, fault, name, kinds[name])
    for witness in WITNESSES[model]:
        probe(jar, model, "none", witness, "INVARIANT")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("jar", type=Path)
    parser.add_argument("--faults", action="store_true")
    parser.add_argument("--model", choices=FAULTS)
    args = parser.parse_args()
    jar = args.jar.resolve(strict=True)
    models = list(FAULTS)
    if not args.faults:
        models.insert(0, "CoordinationWave")
    if args.model:
        models = [args.model]
    for model in models:
        config = (ROOT / (model + ".cfg")).read_text(encoding="utf-8")
        if args.faults:
            run_probes(jar, model, config)
        else:
            check(jar, model, config)


if __name__ == "__main__":
    main()
