import assert from "node:assert/strict";
import fs from "node:fs";

import {
  createCreatorScriptBuildSectionContinuationBand,
  selectCreatorScriptBuildSectionContinuationPrefix,
  selectHistoricallyCompatibleContinuation,
  validateCreatorScriptBuildGeneratedSectionLength,
} from "../../lib/creator/creatorHistoricalQualityCore.ts";

const words = (count, prefix) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`).join(" ");
const sentence = (count, prefix) => `${words(count, prefix)}.`;
const budget = {
  id: "section-4",
  kind: "body",
  role: "limits",
  centralQuestion: "What limits remain?",
  progression: "evidence to limits",
  ownershipBoundary: {
    usage: "control_only_never_narrate",
    owns: ["limits"],
    excludes: ["mechanism"],
  },
  minimumWords: 285,
  targetWords: 317,
  maximumWords: 349,
};

// Exact live terminal shape: the opaque merge reached 378 words. Atomic units
// let the server retain the maximal safe 338-word prefix instead.
const initial = {
  heading: "Limits",
  text: sentence(278, "initial"),
  claimIds: ["claim-initial"],
};
const initialSnapshot = structuredClone(initial);
const continuation = {
  segments: [
    { text: sentence(30, "first"), claimIds: ["claim-retained-a"] },
    { text: sentence(30, "second"), claimIds: ["claim-retained-b"] },
    { text: sentence(40, "discarded"), claimIds: ["claim-discarded"] },
  ],
};
assert.equal(
  278 + continuation.segments.reduce(
    (total, segment) => total + segment.text.trim().split(/\s+/u).length,
    0,
  ),
  378,
);
const recovered = selectCreatorScriptBuildSectionContinuationPrefix({
  previous: initial,
  continuation,
  budget,
});
assert.equal(recovered.accepted, true);
assert.equal(recovered.retainedSegmentCount, 2);
assert.deepEqual(initial, initialSnapshot, "initial candidate must be immutable");
assert.equal(recovered.value.text.startsWith(initial.text), true);
assert.equal(recovered.value.text.endsWith("."), true);
assert.deepEqual(recovered.value.claimIds, [
  "claim-initial",
  "claim-retained-a",
  "claim-retained-b",
]);
assert.equal(recovered.value.claimIds.includes("claim-discarded"), false);
assert.deepEqual(
  validateCreatorScriptBuildGeneratedSectionLength({
    value: recovered.value,
    budget,
  }),
  {
    accepted: true,
    wordCount: 338,
    minimumWords: 285,
    targetWords: 317,
    maximumWords: 349,
    reason: "accepted",
  },
);

const repeated = selectCreatorScriptBuildSectionContinuationPrefix({
  previous: {
    ...initial,
    text: `${sentence(272, "base")} This tension shows why status can migrate outside paid work.`,
  },
  continuation: {
    segments: [{
      text: "This tension shows why status can migrate into new scoreboards.",
      claimIds: [],
    }],
  },
  budget,
});
assert.equal(repeated.accepted, false);
assert.equal(repeated.reason, "local_repetition");

const repeatedWithinContinuation = selectCreatorScriptBuildSectionContinuationPrefix({
  previous: initial,
  continuation: {
    segments: [
      {
        text: "Fresh insight moves status outward.",
        claimIds: [],
      },
      {
        text: "Fresh insight moves status outward again.",
        claimIds: [],
      },
    ],
  },
  budget,
});
assert.equal(repeatedWithinContinuation.accepted, false);
assert.equal(repeatedWithinContinuation.reason, "local_repetition");
assert.equal(
  repeatedWithinContinuation.retainedSegmentCount,
  1,
  "a later continuation segment must be checked against earlier retained segments",
);

const incomplete = selectCreatorScriptBuildSectionContinuationPrefix({
  previous: initial,
  continuation: {
    segments: [{ text: words(20, "unfinished"), claimIds: [] }],
  },
  budget,
});
assert.equal(incomplete.accepted, false);
assert.equal(incomplete.reason, "sentence_incomplete");

const noValidPrefix = selectCreatorScriptBuildSectionContinuationPrefix({
  previous: initial,
  continuation: {
    segments: [
      { text: sentence(5, "short"), claimIds: [] },
      { text: sentence(80, "overshoot"), claimIds: [] },
    ],
  },
  budget,
});
assert.equal(noValidPrefix.accepted, false);
assert.equal(noValidPrefix.reason, "above_maximum");


const bounded = selectHistoricallyCompatibleContinuation({previous:initial,continuation,budget,permittedClaimIds:['claim-initial','claim-retained-a','claim-retained-b','claim-discarded']});
assert.deepEqual(bounded,recovered);
assert.equal(selectHistoricallyCompatibleContinuation({previous:initial,continuation,budget,permittedClaimIds:['claim-initial','claim-retained-a','claim-retained-b']}).reason,'claim_outside_authority');
console.log('F20_F20_1_EXACT_PURE_PREFIX_SUBSET_PASS; 378 attempted -> 338 retained; no discarded claim; cross-segment repetition blocked; provider not restored');
