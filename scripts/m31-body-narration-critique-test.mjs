import assert from "node:assert/strict";
import { test } from "node:test";
import { createCreatorScriptBuildSnapshot } from "../lib/creator/creatorScriptBuild.ts";
import { runCreatorScriptBuildScriptGenerationCoordinator } from "../lib/creator/creatorScriptBuildScriptGenerationCoordinator.ts";
import { runCreatorScriptBuildScriptRepairCoordinator } from "../lib/creator/creatorScriptBuildScriptRepairCoordinator.ts";
import { runCreatorScriptBuildAcceptanceCoordinator } from "../lib/creator/creatorScriptBuildAcceptanceCoordinator.ts";
import { CREATOR_SCRIPT_NARRATION_CRITIQUE_VERSION } from "../lib/creator/creatorScript.ts";
import {
  buildId,
  buildRecord,
  createSnapshot,
  dependencies,
  generationNow,
  generationProposal,
  loadSetup,
  MemoryRepository,
  ownerId,
  repairProposal,
  revision,
} from "./test-support/creator-script-repair-replay.mjs";

async function draft({ enabled = true, duplicate = true, version = CREATOR_SCRIPT_NARRATION_CRITIQUE_VERSION } = {}) {
  const historical = createSnapshot({ requestedDurationSeconds: 300 });
  const snapshot = enabled ? createCreatorScriptBuildSnapshot({
    ...historical,
    contractVersions: {
      ...historical.contractVersions,
      creatorScriptNarrationCritique: version,
    },
  }) : historical;
  const repository = new MemoryRepository(buildRecord(snapshot));
  await runCreatorScriptBuildScriptGenerationCoordinator({
    ownerId,
    buildId,
    dependencies: {
      repository,
      getCurrentProjectRevision: async () => revision,
      executeScriptGeneration: async (input) => {
        const proposal = generationProposal(input, "accepted");
        const body = input.sectionPlan.map((section, index) => ({ section, index }))
          .filter(({ section }) => section.kind === "body");
        assert.equal(body.length, 2);
        const first = proposal.sections[body[0].index];
        const second = proposal.sections[body[1].index];
        first.heading = "Concept Boundaries";
        second.heading = "Method Observations";
        second.claimIds = [...first.claimIds];
        if (duplicate) second.text = first.text.replaceAll(" ", "  ");
        return proposal;
      },
      now: () => generationNow,
    },
  });
  return { repository, before: loadSetup(repository).generation.script };
}

function accept(repository) {
  return runCreatorScriptBuildAcceptanceCoordinator({
    ownerId,
    buildId,
    dependencies: {
      repository,
      getCurrentProjectRevision: async () => revision,
      executeFinalSemanticReview: async (value) => ({ units: value.units.map(({ id }) => ({ id, verdict: "non_factual", proof: [], issue: null, reason: "Synthetic fixture only; journal lifecycle test, not semantic approval." })) }),
      now: () => "2026-10-03T10:00:03.000Z",
    },
  });
}

test("distinct headings cannot conceal duplicate complete narration in a new build", async () => {
  const { repository, before } = await draft();
  await assert.rejects(accept(repository), { code: "CREATOR_SCRIPT_BUILD_REPAIR_PHASE_REQUIRED" });
  assert.equal(repository.build.resultAuthority, null);
  const { deps, inputs, counts } = dependencies(repository, {
    executeScriptRepair: (input, ordinal) => {
      const proposal = repairProposal(input);
      if (ordinal === 1) proposal.section.text = before.sections[1].text;
      return proposal;
    },
  });
  const result = await runCreatorScriptBuildScriptRepairCoordinator({ ownerId, buildId, dependencies: deps });
  const [first, second] = inputs();
  assert.deepEqual(first.repairSectionIds, [before.sections[2].id]);
  const finding = first.repairableViolations.find(({ diagnostics }) => diagnostics.failureType === "body_narration_repeated");
  assert.equal(finding.sectionId, before.sections[2].id);
  assert.equal(finding.diagnostics.comparedSectionId, before.sections[1].id);
  assert.ok(finding.diagnostics.repeatedNarrationWords >= 40);
  assert.match(finding.diagnostics.acceptanceCondition, /distinct grounded narration/);
  assert.equal(second.candidate.rejectionFeedback.reason, "distinctiveness_rejection");
  assert.equal(counts().providerCalls, 2);
  assert.equal(result.repair.candidateCallLimit, 2);
  assert.equal(result.repair.script.revision, before.revision + 1);
  assert.deepEqual(result.repair.script.grounding, before.grounding);
  assert.deepEqual(result.repair.script.sections[2].claimIds, before.sections[2].claimIds);
  assert.deepEqual(result.repair.script.sections.filter((_, index) => index !== 2),
    before.sections.filter((_, index) => index !== 2));
  const final = await accept(repository);
  assert.equal(final.disposition, "ACCEPTED");
  assert.equal(final.acceptance.sourceStage, "repair");
  assert.equal(final.acceptance.report.accepted, true);
  assert.equal((await accept(repository)).disposition, "RESUMED");
});

test("duplicate repair cannot drop the affected section's existing claim bindings", async () => {
  const { repository } = await draft();
  const { deps, inputs, counts } = dependencies(repository, {
    executeScriptRepair: (input, ordinal) => repairProposal(input, ordinal === 1 ? { claimIds: [] } : {}),
  });
  const result = await runCreatorScriptBuildScriptRepairCoordinator({ ownerId, buildId, dependencies: deps });
  assert.equal(inputs()[1].candidate.rejectionFeedback.reason, "required_claim_binding_removed");
  assert.equal(counts().providerCalls, 2);
  assert.equal(result.observedReport.accepted, true);
});

test("shared claim identity is allowed when the narration advances through distinct section roles", async () => {
  const { repository } = await draft({ duplicate: false });
  const { deps, counts } = dependencies(repository);
  const result = await runCreatorScriptBuildScriptRepairCoordinator({ ownerId, buildId, dependencies: deps });
  assert.equal(result.disposition, "NO_REPAIR_REQUIRED");
  assert.equal(result.observedReport.accepted, true);
  assert.equal(counts().providerCalls, 0);
  assert.equal((await accept(repository)).disposition, "ACCEPTED");
});

test("historical snapshots without the policy preserve their original acceptance and replay", async () => {
  const { repository } = await draft({ enabled: false });
  const { deps, counts } = dependencies(repository);
  const result = await runCreatorScriptBuildScriptRepairCoordinator({ ownerId, buildId, dependencies: deps });
  assert.equal(result.disposition, "NO_REPAIR_REQUIRED");
  assert.equal(counts().providerCalls, 0);
  assert.equal((await accept(repository)).disposition, "ACCEPTED");
  assert.equal((await accept(repository)).disposition, "RESUMED");
});

test("an invalid critique version does not fall back to historical acceptance", async () => {
  const { repository } = await draft({ version: "unknown-critique" });
  const { deps, counts } = dependencies(repository);
  await assert.rejects(
    runCreatorScriptBuildScriptRepairCoordinator({ ownerId, buildId, dependencies: deps }),
    /CREATOR_SCRIPT_NARRATION_CRITIQUE_VERSION_INVALID/,
  );
  await assert.rejects(accept(repository), /CREATOR_SCRIPT_NARRATION_CRITIQUE_VERSION_INVALID/);
  assert.equal(counts().providerCalls, 0);
  assert.equal(repository.build.resultAuthority, null);
});
