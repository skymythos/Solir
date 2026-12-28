import { test } from "node:test";
import * as ci from "./workflow/tests/ci.mjs";
import * as delivery from "./workflow/tests/delivery.mjs";
import * as planning from "./workflow/tests/planning.mjs";
import * as reviews from "./workflow/tests/reviews.mjs";
import * as solutions from "./workflow/tests/solutions.mjs";

test("scoped baseline preserves unrelated work, deletions and new files", planning.scopedBaseline);
test(
  "desktop runner changes exercise the local contracts without opening a display",
  planning.desktopScope
);
test("route affected models without a blanket formal run", planning.formalScope);
test(
  "a settled request still needs its technical plan before dispatch or implementation",
  reviews.implementationPlan
);
test(
  "analysis is read-only, precise repairs need a basis and prototype permissions stay isolated",
  reviews.reviewBoundaries
);
test(
  "visual reviews bind the real page baseline, scoped variant and rendered owner",
  reviews.visualPreview
);
test(
  "native previews require the actual owner and distinct binary artifacts",
  reviews.nativePreview
);
test("design decision binds user, full journey, scopes and pixels", reviews.designDecision);
test(
  "delivery binds scenario, implementation, binary, inputs and actual frames",
  delivery.visualReceipt
);
test("CI recovers an unadvertised comparison commit without changing refs", ci.recoverBase);
test(
  "quick CI compares new branches with the default branch and checks a new root in full",
  ci.branchComparison
);
test(
  "pushes and PRs run the quick checks while integration and releases keep full gates",
  ci.workflowTriggers
);
test("integration runs Go tests and only Nightly adds race and timed fuzzing", ci.nightlyChecks);
test("hosted workflows avoid retired Node 20 actions", ci.actionRuntimes);
test("nightly and local audits share the pinned full NilAway check", ci.nilAwayScope);
test("feature checks and the Go gate enforce the same dependency manifest", ci.dependencyScope);
test("only manual deep audits can opt into Intel runners", ci.manualAuditRunner);
test("live E2E builds both canvas bundles before checking them", ci.liveBundles);
test("the session cap and proactive delegation contract agree", planning.sessionCap);
test(
  "planning distinguishes solo work, unresolved ownership and potential parallel work",
  planning.delegation
);
test(
  "runtime instructions and relevant skills point to the same workflow",
  planning.sharedWorkflow
);
test(
  "delivery survives staging and committing unchanged sources but rejects edits",
  delivery.stableSources
);
test(
  "legacy delivery accepts only the original permutation of all current sources",
  delivery.legacySourceOrder
);
test(
  "nonvisual delivery requires a nonempty log, a clean outcome and a matching receipt",
  delivery.nonvisualReceipt
);
test(
  "an approved style cannot authorize a journey or substitute a new keyframe",
  reviews.styleDecision
);
test(
  "architecture decisions require grounded evidence, owned modules and a failure case each",
  solutions.architectureEvidence
);
test(
  "peer comparisons must inform a decision and disclose research gaps",
  solutions.peerComparison
);
test(
  "proposal review shows the rationale and binds observations and measurements to delivery",
  solutions.proposalDelivery
);
test(
  "runtime and identity proposals route to the relevant skills without burdening local repairs",
  planning.runtimeSkills
);
test(
  "an account switch routes UI reviews to identity, runtime and interaction checks",
  planning.identitySkills
);
test(
  "plan distinguishes changed lines on the same path without disclosing the diff",
  planning.changeHints
);
