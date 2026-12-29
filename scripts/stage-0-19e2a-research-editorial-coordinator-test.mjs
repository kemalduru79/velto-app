import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createHtmlSourceCaptureV2, serializeHtmlSourceCapture, rehydrateHtmlSourceCapture } from "../lib/research/originalSourceRepresentation.ts";
import { FIXED_EDITORIAL_RECOVERY_POLICY, createEditorialGroundingInput, validateEditorialGrounding, projectEditorialGrounding } from "../lib/creator/creatorScriptBuildEditorialGrounding.ts";
import { readOriginalSourceHtmlBlocks, verifyOriginalSourceEvidence } from "../lib/research/originalSourceEvidence.ts";
import { createCreatorResearchIntentFromBrief } from "../lib/research/creatorResearchIntent.ts";
import { resolveClaimAuthority } from "../lib/research/claimAuthorityResolver.ts";

import {
  assertCreatorScriptBuildCheckpointIdentity,
  assertCreatorScriptBuildOperationTransition,
  assertCreatorScriptBuildTransition,
  createCreatorScriptBuildCheckpointId,
  createCreatorScriptBuildIdempotencyKey,
  createCreatorScriptBuildOperationId,
  createCreatorScriptBuildSnapshot,
} from "../lib/creator/creatorScriptBuild.ts";
import {
  CreatorScriptBuildCoordinatorBlockedError,
  CreatorScriptBuildStageExecutionError,
  createCreatorScriptBuildResearchExecutionInput,
  runCreatorScriptBuildResearchEditorialCoordinator,
} from "../lib/creator/creatorScriptBuildResearchEditorialCoordinator.ts";

const ownerId = "00000000-0000-4000-8000-000000000002";
const buildId = "10000000-0000-4000-8000-000000000001";
const projectId = "00000000-0000-4000-8000-000000000001";
const revision = "2026-10-02T12:00:00.000Z";
const snapshot = createCreatorScriptBuildSnapshot({
  projectId,
  expectedProjectRevision: revision,
  strategyFingerprint: "strategy-fingerprint-e2a",
  language: "en",
  requestedDurationSeconds: 660,
  strategy: {
    topic: "Memory and identity",
    researchSubject: "How reconstructive memory shapes autobiographical identity",
    title: "The Memory That Made You",
    contentType: "documentary essay",
    format: "long-form",
    selectedDirectionId: "direction-a",
    selectedHook: "What if the memory defining you changed every time you recalled it?",
    approvedStrategy: { selectedDirectionId: "direction-a" },
  },
  creatorProfile: { audience: "educated general audience", voice: "documentary" },
  contractVersions: {
    canonicalEditorialGraph: "0.19A",
    editorialEvidenceSpanCatalog: "0.19B",
    claimAuthorityResolver: "0.19C",
    creatorScriptAcceptance: "0.19D",
    creatorScriptBuild: "0.19E1",
    creatorScriptResearchEditorialCoordinator: "0.19E2A-A3",
  },
});

function clone(value) {
  return structuredClone(value);
}

function buildRecord(state = "REQUESTED") {
  return {
    buildId,
    ownerId,
    projectId,
    idempotencyKey: createCreatorScriptBuildIdempotencyKey({ ownerId, snapshot }),
    state,
    snapshot,
    checkpoints: {},
    failure: null,
    resultAuthority: null,
    createdAt: revision,
    updatedAt: revision,
  };
}

class MemoryRepository {
  constructor(initialBuild = buildRecord()) {
    this.build = clone(initialBuild);
    this.operations = new Map();
  }

  async request() {
    throw new Error("unused");
  }

  async getForOwner(requestedBuildId, requestedOwnerId) {
    return requestedBuildId === this.build.buildId && requestedOwnerId === this.build.ownerId
      ? clone(this.build)
      : null;
  }

  async getByIdempotencyForOwner() {
    return null;
  }

  async transition(input) {
    assert.equal(input.ownerId, this.build.ownerId);
    assert.equal(input.buildId, this.build.buildId);
    assert.equal(input.expectedState, this.build.state);
    assertCreatorScriptBuildTransition(input.expectedState, input.nextState);
    this.build = {
      ...this.build,
      state: input.nextState,
      failure: input.failure || null,
      resultAuthority: input.resultAuthority ?? null,
      updatedAt: "2026-10-02T12:00:10.000Z",
    };
    return clone(this.build);
  }

  async saveCheckpoint(input) {
    assert.equal(input.ownerId, this.build.ownerId);
    assert.equal(input.buildId, this.build.buildId);
    assert.equal(input.expectedBuildState, this.build.state);
    assertCreatorScriptBuildCheckpointIdentity({ buildId: input.buildId, checkpoint: input.checkpoint });
    const previous = this.build.checkpoints[input.checkpoint.stage] || null;
    const allowed = !previous
      ? ["PENDING", "RUNNING"].includes(input.checkpoint.status)
      : previous.status === "PENDING"
        ? ["RUNNING", "COMPLETED", "FAILED"].includes(input.checkpoint.status)
        : previous.status === "RUNNING"
          ? ["COMPLETED", "FAILED"].includes(input.checkpoint.status)
          : false;
    if (!allowed && JSON.stringify(previous) !== JSON.stringify(input.checkpoint)) {
      throw new Error("CHECKPOINT_TRANSITION_INVALID");
    }
    this.build = {
      ...this.build,
      checkpoints: {
        ...this.build.checkpoints,
        [input.checkpoint.stage]: clone(input.checkpoint),
      },
    };
    return clone(this.build);
  }

  async requestOperation(input) {
    const operationId = createCreatorScriptBuildOperationId(input);
    const existing = this.operations.get(operationId);
    if (existing) return { operation: clone(existing), created: false };
    const operation = {
      operationId,
      buildId: input.buildId,
      ownerId: input.ownerId,
      stage: input.stage,
      operationType: input.operationType,
      semanticFingerprint: input.semanticFingerprint,
      contractVersion: input.contractVersion,
      state: "PENDING",
      resultReference: null,
      failure: null,
      createdAt: revision,
      updatedAt: revision,
    };
    this.operations.set(operationId, operation);
    return { operation: clone(operation), created: true };
  }

  async admitEditorialChildDispatch({ operationId }) {
    assert.equal(this.operations.get(operationId)?.state, "PENDING");
  }

  async getOperationForOwner(operationId, requestedBuildId, requestedOwnerId) {
    const operation = this.operations.get(operationId);
    if (!operation || operation.buildId !== requestedBuildId || operation.ownerId !== requestedOwnerId) return null;
    return clone(operation);
  }

  async transitionOperation(input) {
    const operation = this.operations.get(input.operationId);
    assert.ok(operation);
    assert.equal(operation.state, input.expectedState);
    assertCreatorScriptBuildOperationTransition(input.expectedState, input.nextState);
    const next = {
      ...operation,
      state: input.nextState,
      resultReference: input.resultReference ?? null,
      failure: input.failure || null,
      updatedAt: "2026-10-02T12:00:11.000Z",
    };
    this.operations.set(input.operationId, next);
    return clone(next);
  }
}

const researchOutput = {
  sources: [
    {
      sourceId: "web:https://example.test/memory",
      adapterId: "web",
      mediaKind: "article",
      externalId: null,
      title: "Memory Reconstruction",
      url: "https://example.test/memory",
      publisher: "Example Research",
      author: "A. Researcher",
      publishedAt: "2026-01-01",
      language: "en",
      summary: "Remembering is reconstructive rather than a literal replay. Repeated recall can change details while preserving a coherent autobiographical story.",
      thumbnailUrl: null,
      durationSec: null,
      metrics: {},
      sourceMetadata: {},
    },
  ],
  lanes: [
    {
      laneId: "baseline",
      purpose: "baseline",
      required: true,
      status: "ready",
      sourceIds: ["web:https://example.test/memory"],
    },
    {
      laneId: "counter-evidence",
      purpose: "counter_evidence",
      required: true,
      status: "ready",
      sourceIds: ["web:https://example.test/memory"],
    },
  ],
};

function dependencies(repository, overrides = {}) {
  let researchCalls = 0;
  let editorialCalls = 0;
  const deps = {
    repository,
    getCurrentProjectRevision: async () => revision,
    executeResearch: async (input) => {
      researchCalls += 1;
      assert.deepEqual(input, createCreatorScriptBuildResearchExecutionInput(snapshot));
      return researchOutput;
    },
    executeEditorialProposal: async (input) => {
      editorialCalls += 1;
      assert.equal(input.sources.length, 1);
      assert.ok(input.candidateSpans.length > 0);
      assert.deepEqual(input.sourceResearchPurposes["web:https://example.test/memory"], ["baseline", "counter_evidence"]);
      const span = input.candidateSpans[0];
      return {
        proposal: {
          items: [
            {
              claim: {
                text: "Remembering is reconstructive rather than a literal replay.",
                claimType: "FACT",
                propositionKind: "world_state",
                origin: { attributedEntity: null, referencedWork: null },
              },
              evidenceSelections: [
                {
                  sourceId: span.sourceId,
                  spanId: span.spanId,
                  stance: "supports",
                  contextNote: "Direct support for the reconstructive-memory statement.",
                },
              ],
            },
          ],
        },
      };
    },
    now: () => "2026-10-02T12:00:05.000Z",
    ...overrides,
  };
  return {
    deps,
    counts: () => ({ researchCalls, editorialCalls }),
  };
}

// 1. Fresh work advances deterministically through snapshot, research and canonical editorial compilation.
{
  const repository = new MemoryRepository();
  const { deps, counts } = dependencies(repository);
  const result = await runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps });
  assert.equal(result.build.state, "EDITORIAL_COMPILED");
  assert.equal(result.disposition, "ADVANCED");
  assert.equal(result.research.sources.length, 1);
  assert.equal(result.editorial.graph.claims.length, 1);
  assert.equal(result.editorial.graph.evidence.length, 1);
  assert.equal(result.editorial.graph.links.length, 1);
  assert.match(result.editorial.graph.claims[0].claimId, /^claim:v2:[0-9a-f]{64}$/u);
  assert.match(result.editorial.graph.evidence[0].evidenceId, /^evidence:v2:[0-9a-f]{64}$/u);
  assert.equal(result.editorial.graph.links[0].claimId, result.editorial.graph.claims[0].claimId);
  assert.equal(result.editorial.graph.links[0].evidenceId, result.editorial.graph.evidence[0].evidenceId);
  assert.deepEqual(counts(), { researchCalls: 1, editorialCalls: 1 });
  assert.equal(repository.build.checkpoints.research.status, "COMPLETED");
  assert.equal(repository.build.checkpoints.editorial.status, "COMPLETED");
}

// 2. An already compiled build is a no-op; paid operations are not repeated.
{
  const repository = new MemoryRepository();
  const first = dependencies(repository);
  await runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: first.deps });
  const second = dependencies(repository, {
    executeResearch: async () => { throw new Error("must not run"); },
    executeEditorialProposal: async () => { throw new Error("must not run"); },
  });
  const result = await runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: second.deps });
  assert.equal(result.disposition, "ALREADY_ADVANCED");
  assert.equal(result.build.state, "EDITORIAL_COMPILED");
}

// 3. Project authority is checked before paid work; stale work terminates without provider calls.
{
  const repository = new MemoryRepository();
  const { deps, counts } = dependencies(repository, {
    getCurrentProjectRevision: async () => "2026-10-02T12:00:01.000Z",
  });
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps }),
    (error) => error instanceof CreatorScriptBuildCoordinatorBlockedError && error.code === "CREATOR_SCRIPT_BUILD_PROJECT_STALE",
  );
  assert.equal(repository.build.state, "STALE");
  assert.deepEqual(counts(), { researchCalls: 0, editorialCalls: 0 });
}

// 4. A pre-existing PENDING operation is never silently re-executed after an uncertain crash boundary.
{
  const repository = new MemoryRepository({ ...buildRecord(), state: "SNAPSHOTTED" });
  const researchInput = createCreatorScriptBuildResearchExecutionInput(snapshot);
  // Seed through the repository API so the operation identity matches coordinator semantics later.
  const { deps, counts } = dependencies(repository);
  const pendingBuild = await repository.saveCheckpoint({
    ownerId,
    buildId,
    expectedBuildState: "SNAPSHOTTED",
    checkpoint: {
      checkpointId: createCreatorScriptBuildCheckpointId({
        buildId,
        stage: "research",
        contractVersion: "creator-script-build-research-checkpoint-v1",
      }),
      stage: "research",
      status: "PENDING",
      contractVersion: "creator-script-build-research-checkpoint-v1",
      operationId: null,
      outputReference: null,
      diagnostics: {},
      startedAt: null,
      completedAt: null,
    },
  });
  assert.equal(pendingBuild.state, "SNAPSHOTTED");
  // Capture the operation identity by temporarily letting requestOperation create it, then keep it PENDING.
  const originalRequestOperation = repository.requestOperation.bind(repository);
  let captured = false;
  repository.requestOperation = async (input) => {
    const result = await originalRequestOperation(input);
    if (!captured) {
      captured = true;
      return { operation: result.operation, created: false };
    }
    return result;
  };
  assert.equal(researchInput.subject, snapshot.strategy.researchSubject);
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps }),
    (error) => error instanceof CreatorScriptBuildCoordinatorBlockedError && error.code === "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED",
  );
  assert.deepEqual(counts(), { researchCalls: 0, editorialCalls: 0 });
}

// 5. Unknown external outcome is persisted as OUTCOME_UNCERTAIN and is not retried automatically.
{
  const repository = new MemoryRepository();
  const first = dependencies(repository, {
    executeResearch: async () => {
      throw new CreatorScriptBuildStageExecutionError({
        category: "PROVIDER",
        code: "RESEARCH_PROVIDER_OUTCOME_UNKNOWN",
        retryability: "UNKNOWN_OUTCOME",
      });
    },
  });
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: first.deps }),
    (error) => error instanceof CreatorScriptBuildCoordinatorBlockedError && error.code === "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED",
  );
  assert.equal(repository.build.state, "SNAPSHOTTED");
  assert.equal([...repository.operations.values()][0].state, "OUTCOME_UNCERTAIN");
  const second = dependencies(repository);
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: second.deps }),
    (error) => error instanceof CreatorScriptBuildCoordinatorBlockedError && error.code === "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED",
  );
  assert.deepEqual(second.counts(), { researchCalls: 0, editorialCalls: 0 });
}

// 6. Known provider failure is durable and terminates the build rather than silently retrying.
{
  const repository = new MemoryRepository();
  const { deps } = dependencies(repository, {
    executeResearch: async () => {
      throw new CreatorScriptBuildStageExecutionError({
        category: "PROVIDER",
        code: "RESEARCH_PROVIDER_FAILED",
        retryability: "RETRYABLE",
      });
    },
  });
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps }),
    (error) => error instanceof CreatorScriptBuildCoordinatorBlockedError && error.code === "RESEARCH_PROVIDER_FAILED",
  );
  assert.equal(repository.build.state, "FAILED");
  assert.equal(repository.build.failure.code, "RESEARCH_PROVIDER_FAILED");
  assert.equal(repository.build.checkpoints.research.status, "FAILED");
  assert.equal([...repository.operations.values()][0].state, "FAILED");
}

// 7. Provider-authored relational IDs are rejected before canonical compilation and fail as MODEL_CONTRACT.
{
  const repository = new MemoryRepository();
  const { deps } = dependencies(repository, {
    executeEditorialProposal: async (input) => ({
      proposal: {
        items: [
          {
            claim: {
              claimId: "provider-claim-1",
              text: "Remembering is reconstructive rather than a literal replay.",
              claimType: "FACT",
              propositionKind: "world_state",
              origin: { attributedEntity: null, referencedWork: null },
            },
            evidenceSelections: [{
              sourceId: input.candidateSpans[0].sourceId,
              spanId: input.candidateSpans[0].spanId,
              stance: "supports",
              contextNote: null,
            }],
          },
        ],
      },
    }),
  });
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps }),
    (error) => error instanceof CreatorScriptBuildCoordinatorBlockedError && error.code === "CREATOR_SCRIPT_BUILD_EDITORIAL_PROPOSAL_INVALID",
  );
  assert.equal(repository.build.state, "FAILED");
  assert.equal(repository.build.failure.category, "MODEL_CONTRACT");
}

// 8. A deterministic post-response model-contract failure is durable, does
// not become OUTCOME_UNCERTAIN, and cannot execute the provider twice.
{
  const repository = new MemoryRepository();
  const knownFailureCode =
    "CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID";
  let modelContractCalls = 0;
  const first = dependencies(repository, {
    executeEditorialProposal: async () => {
      modelContractCalls += 1;
      throw new CreatorScriptBuildStageExecutionError({
        category: "MODEL_CONTRACT",
        code: knownFailureCode,
        retryability: "NON_RETRYABLE",
      });
    },
  });
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({
      ownerId,
      buildId,
      dependencies: first.deps,
    }),
    (error) =>
      error instanceof CreatorScriptBuildCoordinatorBlockedError &&
      error.code === knownFailureCode,
  );
  assert.equal(modelContractCalls, 1);
  assert.equal(repository.build.state, "FAILED");
  assert.equal(repository.build.failure.category, "MODEL_CONTRACT");
  assert.equal(repository.build.failure.retryability, "NON_RETRYABLE");
  const editorialOperation = [...repository.operations.values()].find(
    (operation) => operation.stage === "editorial",
  );
  assert.equal(editorialOperation.state, "FAILED");
  assert.equal(
    [...repository.operations.values()].some(
      (operation) => operation.state === "OUTCOME_UNCERTAIN",
    ),
    false,
  );
  assert.deepEqual(first.counts(), { researchCalls: 1, editorialCalls: 0 });

  const second = dependencies(repository, {
    executeResearch: async () => { throw new Error("must not rerun research"); },
    executeEditorialProposal: async () => {
      modelContractCalls += 1;
      throw new Error("must not rerun editorial");
    },
  });
  const terminal = await runCreatorScriptBuildResearchEditorialCoordinator({
    ownerId,
    buildId,
    dependencies: second.deps,
  });
  assert.equal(terminal.build.state, "FAILED");
  assert.deepEqual(second.counts(), { researchCalls: 0, editorialCalls: 0 });
  assert.equal(modelContractCalls, 1);
}

// 9. A genuinely ambiguous editorial provider execution retains the existing
// reconciliation-required path and is not automatically executed again.
{
  const repository = new MemoryRepository();
  let ambiguousCalls = 0;
  const first = dependencies(repository, {
    executeEditorialProposal: async () => {
      ambiguousCalls += 1;
      throw new Error("simulated ambiguous provider transport");
    },
  });
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({
      ownerId,
      buildId,
      dependencies: first.deps,
    }),
    (error) =>
      error instanceof CreatorScriptBuildCoordinatorBlockedError &&
      error.code === "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED",
  );
  assert.equal(ambiguousCalls, 1);
  const editorialOperation = [...repository.operations.values()].find(
    (operation) => operation.stage === "editorial",
  );
  assert.equal(editorialOperation.state, "OUTCOME_UNCERTAIN");
  assert.equal(repository.build.state, "RESEARCH_READY");

  const second = dependencies(repository, {
    executeResearch: async () => { throw new Error("must not rerun research"); },
    executeEditorialProposal: async () => {
      ambiguousCalls += 1;
      throw new Error("must not rerun editorial");
    },
  });
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({
      ownerId,
      buildId,
      dependencies: second.deps,
    }),
    (error) =>
      error instanceof CreatorScriptBuildCoordinatorBlockedError &&
      error.code === "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED",
  );
  assert.equal(ambiguousCalls, 1);
  assert.deepEqual(second.counts(), { researchCalls: 0, editorialCalls: 0 });
}

// 10. Owner scoping stays at the repository boundary.
{
  const repository = new MemoryRepository();
  const { deps } = dependencies(repository);
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({
      ownerId: "00000000-0000-4000-8000-000000000099",
      buildId,
      dependencies: deps,
    }),
    /CREATOR_SCRIPT_BUILD_NOT_FOUND/u,
  );
}

// 11. A confirmed completed paid operation is reused after a crash before checkpoint completion.
{
  const repository = new MemoryRepository();
  const originalSaveCheckpoint = repository.saveCheckpoint.bind(repository);
  let crashInjected = false;
  repository.saveCheckpoint = async (input) => {
    if (
      !crashInjected &&
      input.checkpoint.stage === "research" &&
      input.checkpoint.status === "COMPLETED"
    ) {
      crashInjected = true;
      throw new Error("SIMULATED_PROCESS_CRASH_AFTER_OPERATION_COMPLETION");
    }
    return await originalSaveCheckpoint(input);
  };
  const first = dependencies(repository);
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: first.deps }),
    /SIMULATED_PROCESS_CRASH_AFTER_OPERATION_COMPLETION/u,
  );
  assert.equal([...repository.operations.values()][0].state, "COMPLETED");
  assert.equal(repository.build.state, "SNAPSHOTTED");
  assert.equal(repository.build.checkpoints.research.status, "RUNNING");

  repository.saveCheckpoint = originalSaveCheckpoint;
  const second = dependencies(repository, {
    executeResearch: async () => { throw new Error("research must be reused"); },
  });
  const resumed = await runCreatorScriptBuildResearchEditorialCoordinator({
    ownerId,
    buildId,
    dependencies: second.deps,
  });
  assert.equal(resumed.build.state, "EDITORIAL_COMPILED");
  assert.deepEqual(second.counts(), { researchCalls: 0, editorialCalls: 1 });
}

// 10. The coordinator contract participates in immutable build authority.
{
  const incompatibleSnapshot = createCreatorScriptBuildSnapshot({
    ...snapshot,
    strategy: {
      ...snapshot.strategy,
      approvedStrategy: { ...snapshot.strategy.approvedStrategy },
    },
    creatorProfile: { ...snapshot.creatorProfile },
    contractVersions: {
      ...snapshot.contractVersions,
      creatorScriptResearchEditorialCoordinator: "0.19E2B",
    },
  });
  const repository = new MemoryRepository({
    ...buildRecord(),
    snapshot: incompatibleSnapshot,
    idempotencyKey: createCreatorScriptBuildIdempotencyKey({ ownerId, snapshot: incompatibleSnapshot }),
  });
  const { deps, counts } = dependencies(repository);
  await assert.rejects(
    runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps }),
    /RESEARCH_EDITORIAL_CONTRACT_MISMATCH/u,
  );
  assert.deepEqual(counts(), { researchCalls: 0, editorialCalls: 0 });
}

// 11. A URL returned by discovery grants no authority to freeze new research.
{
  const hash = value => createHash("sha256").update(value).digest("hex");
  const source = researchOutput.sources[0];
  const passages = source.summary.split(/(?<=\.) /u);
  const sha256 = hash("independently retained fixture HTML");
  const intent = createCreatorResearchIntentFromBrief(
    `Required original source: ${source.url}\nOriginal-source blocks <${source.url}> ${sha256} 50-120,121-230`,
  );
  const selectedSnapshot = createCreatorScriptBuildSnapshot({
    ...snapshot, strategy: { ...snapshot.strategy, researchIntent: intent },
  });
  const newBuild = {
    ...buildRecord(), snapshot: selectedSnapshot,
    idempotencyKey: createCreatorScriptBuildIdempotencyKey({ ownerId, snapshot: selectedSnapshot }),
  };
  const requiredOriginalSources = [{
    sourceId: source.sourceId, url: source.url, documentSha256: sha256,
    blocks: passages.map((passage, index) => {
      const start = index ? passages[0].length + 1 : 0;
      return { start, end: start + passage.length, rawStart: index ? 121 : 50, rawEnd: index ? 230 : 120, sha256: hash(passage) };
    }),
  }];
  for (const output of [researchOutput, {
    ...researchOutput, requiredOriginalSources: [{ ...requiredOriginalSources[0], documentSha256: "0".repeat(64) }],
  }]) {
    const repository = new MemoryRepository(newBuild);
    const { deps, counts } = dependencies(repository, { executeResearch: async () => output });
    await assert.rejects(runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps }), /RESEARCH_RESULT_INVALID/u);
    assert.notEqual(repository.build.checkpoints.research.status, "COMPLETED");
    assert.equal(counts().editorialCalls, 0);
  }
  const repository = new MemoryRepository(newBuild);
  const { deps } = dependencies(repository, {
    executeResearch: async () => ({ ...researchOutput, requiredOriginalSources }),
    executeEditorialProposal: async input => {
      assert.deepEqual(input.candidateSpans.map(span => span.text).toSorted(), passages.toSorted());
      assert.deepEqual(repository.build.checkpoints.research.outputReference.result.requiredOriginalSources, requiredOriginalSources);
      return dependencies(repository).deps.executeEditorialProposal(input);
    },
  });
  const verified = await runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps });
  assert.equal(verified.build.state, "EDITORIAL_COMPILED");
  console.log("REQUIRED_ORIGINAL_CHECKPOINT=PASS URL-only and mismatched digest fail before freeze");

  const otherSource = {
    ...source, url: "https://other.example.test/memory", sourceId: "web:https://other.example.test/memory",
    title: "An unrelated publication", summary: "The archive contains several accounts of memory reconstruction and recall.",
  };
  const alias = `${source.url}/`;
  const cases = [
    { reference: alias, expected: source.url, primary: true },
    { reference: source.sourceId, expected: source.sourceId, primary: true },
    { reference: `${alias}?edition=2022` },
    { reference: `${alias}?utm_source=example` },
    { reference: `${alias}#another-section` },
    { reference: `${alias}chapter` },
    { reference: `${alias}/` },
    { reference: alias.replace("https:", "http:") },
    { reference: alias.replace("example.test", "example.test.evil.example") },
    { reference: alias.replace("example.test", "user@example.test") },
    { reference: `web:${alias}` },
    { reference: alias, discoveryOnly: true },
    { reference: alias, crossDocument: true },
    { reference: alias, contextOnly: true },
    { reference: alias, tampered: true },
    { reference: alias, crossDocument: true, forgedSourcePair: true },
  ];
  for (const example of cases) {
    const seeded = new MemoryRepository(example.discoveryOnly ? buildRecord() : newBuild);
    const { deps: testDeps } = dependencies(seeded, {
      executeResearch: async () => ({
        ...researchOutput,
        sources: [...researchOutput.sources, otherSource],
        ...(!example.discoveryOnly ? { requiredOriginalSources } : {}),
      }),
      executeEditorialProposal: async input => {
        const chosen = input.candidateSpans.find(span =>
          span.sourceId === (example.crossDocument ? otherSource.sourceId : source.sourceId));
        assert(chosen);
        return { proposal: { items: [{
          claim: {
            text: "Remembering is reconstructive rather than a literal replay.",
            claimType: "FACT",
            propositionKind: "document_assertion",
            origin: { attributedEntity: null, referencedWork: example.reference },
          },
          evidenceSelections: [{
            sourceId: example.forgedSourcePair ? source.sourceId : chosen.sourceId,
            spanId: example.tampered ? `${chosen.spanId}-tampered` : chosen.spanId,
            stance: example.contextOnly ? "contextualizes" : "supports",
            contextNote: null,
          }],
        }] } };
      },
    });
    const run = () => runCreatorScriptBuildResearchEditorialCoordinator({
      ownerId, buildId, dependencies: testDeps,
    });
    if (example.tampered) {
      await assert.rejects(run, /CREATOR_SCRIPT_BUILD_EDITORIAL_COMPILE_INVALID/u);
      assert.equal(seeded.build.state, "FAILED");
      continue;
    }
    const result = await run();
    assert.equal(result.build.state, "EDITORIAL_COMPILED");
    const { graph, sourceAssessments } = result.editorial;
    if (example.forgedSourcePair) assert.equal(graph.links.length, 0);
    assert.equal(graph.claims[0].origin.referencedWork, example.expected ?? example.reference);
    assert.equal(graph.claims[0].origin.attributedEntity, null);
    assert.equal(resolveClaimAuthority({ graph, sourceAssessments }).claims[0].qualifyingPrimaryEvidenceIds.length,
      example.primary ? 1 : 0, JSON.stringify(example));
    const operation = [...seeded.operations.values()].find(value => value.operationType === "creator_editorial_proposal_v2");
    assert.equal(operation.resultReference.proposal.items[0].claim.origin.referencedWork, example.reference);
    const frozen = seeded.build.checkpoints.research.outputReference.result;
    assert.equal(frozen.sources.find(item => item.sourceId === source.sourceId).url, source.url);
    assert.deepEqual(frozen.requiredOriginalSources, example.discoveryOnly ? undefined : requiredOriginalSources);
  }
  console.log("REQUIRED_ORIGINAL_WORK_ALIAS=PASS exact source and span, immutable provider capture, no query, fragment, host, path or discovery-only substitution");

}

{
  const phrase = "The transport survey counted 240 trips in Bristol in 2024.";
  const originalSource = {
    ...researchOutput.sources[0], title: "Municipal Transport Survey", summary: phrase,
  };
  for (const fixture of [
    { text: phrase, verdict: "full" },
    { text: phrase + " That led to a nationwide enforcement campaign.", verdict: "partial", gap: "No nationwide enforcement is stated." },
    { text: phrase.replace("Bristol", "Leeds"), verdict: "partial", gap: "The source measures Bristol." },
    { text: phrase.replace("2024", "2023"), verdict: "partial", gap: "The source measures 2024." },
    { text: "Municipal rules require operators to report trips.", verdict: "unsupported", gap: "The survey states no reporting rule." },
    { text: "The trip count applies to all fare classes.", verdict: "needs_review", gap: "The survey does not define the fare classes." },
    { text: phrase, verdict: "full", forged: true },
    { text: phrase, verdict: "full", fabricatedQuote: true },
    { text: phrase, verdict: "full", missingVerdict: true },
    { text: phrase, verdict: "full", missingPrimary: true },
  ]) {
    const scoped = new MemoryRepository();
    let calls = 0;
    const { deps } = dependencies(scoped, {
      executeResearch: async () => ({ ...researchOutput, sources: [originalSource] }),
      executeEditorialProposal: async input => ({ proposal: { items: [{
        claim: { text: fixture.text, claimType: "FACT", propositionKind: "document_assertion",
          origin: { attributedEntity: null, referencedWork: fixture.missingPrimary ? "Unrelated Transport Report" : originalSource.url } },
        evidenceSelections: [{ sourceId: originalSource.sourceId, spanId: input.candidateSpans[0].spanId, stance: "supports", contextNote: null }],
      }] } }),
      executeEditorialGrounding: async input => {
        calls++;
        assert.equal(input.pairs.length, 1);
        const [pair] = input.pairs;
        assert.equal(pair.text, fixture.text);
        assert.equal(pair.excerpt, phrase);
        const full = fixture.verdict === "full";
        return { reviews: fixture.missingVerdict ? [] : [{
          claimId: pair.claimId, evidenceId: fixture.forged ? "foreign-evidence" : pair.evidenceId,
          verdict: fixture.verdict, gap: fixture.gap ?? null,
          quote: full ? (fixture.fabricatedQuote ? "Fabricated wording absent from the survey." : phrase) : null,
        }] };
      },
    });
    const run = () => runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps });
    if (fixture.verdict === "full" && !fixture.forged && !fixture.fabricatedQuote && !fixture.missingVerdict && !fixture.missingPrimary) {
      const done = await run();
      assert.equal(done.build.state, "EDITORIAL_COMPILED");
      assert.equal(done.editorial.graph.claims[0].text, phrase);
      assert.equal(resolveClaimAuthority({ graph: done.editorial.graph, sourceAssessments: done.editorial.sourceAssessments }).claims[0].status, "SUPPORTED_PRIMARY");
    } else {
      await assert.rejects(run, /CREATOR_SCRIPT_BUILD_PREFREEZE_GROUNDING_(BLOCKED|RESPONSE_INVALID)/u);
      assert.equal(scoped.build.state, "FAILED");
      assert.equal(scoped.build.checkpoints.editorial.status, "FAILED");
      assert.equal(scoped.build.checkpoints.editorial.outputReference, null);
    }
    assert.equal(calls, 1);
  }
  console.log("PREFREEZE_GROUNDING_NON_MONTREAL=PASS multi-detail source; causal, policy, scope and identity negatives; no frozen partial claim");
}

{
  const assertion = "The dock closed for repairs, and those repairs lasted 4.5 months.";
  const incomplete = "Those repairs lasted 4.5 months.";
  const complete = assertion;
  const origin = { attributedEntity: null, referencedWork: researchOutput.sources[0].url };
  for (const fixture of [
    { excerpt: "... " + incomplete, highlight: assertion + " ... " + incomplete, blocked: true },
    { excerpt: "… " + incomplete, highlight: assertion + " … " + incomplete, blocked: true },
    { excerpt: ". . . " + incomplete, highlight: assertion + " . . . " + incomplete, blocked: true },
    { excerpt: incomplete, highlight: assertion + " ... " + incomplete, blocked: true },
    { excerpt: complete, highlight: complete, blocked: false },
    { excerpt: complete, highlight: complete + " … ", alternate: complete, blocked: false },
  ]) {
    const source = {
      ...researchOutput.sources[0], title: "Dock repair notice",
      summary: fixture.excerpt,
      sourceMetadata: {
        verifiedPassageAuthority: "exa-source-highlight-v1",
        verifiedPassage1: fixture.highlight,
        ...(fixture.alternate ? { verifiedPassage2: fixture.alternate } : {}),
      },
    };
    const scoped = new MemoryRepository();
    let evaluations = 0;
    const { deps } = dependencies(scoped, {
      executeResearch: async () => ({ ...researchOutput, sources: [source] }),
      executeEditorialProposal: async input => ({ proposal: { items: [{
        claim: { text: assertion, claimType: "FACT", propositionKind: "document_assertion", origin },
        evidenceSelections: [{ sourceId: source.sourceId, spanId: input.candidateSpans[0].spanId, stance: "supports", contextNote: null }],
      }] } }),
      executeEditorialGrounding: async ({ pairs }) => {
        evaluations++;
        assert.equal(pairs.length, 1);
        return { reviews: pairs.map(({ claimId, evidenceId, excerpt }) =>
          ({ claimId, evidenceId, verdict: "full", quote: excerpt, gap: null })) };
      },
    });
    const run = () => runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps });
    if (fixture.blocked) {
      await assert.rejects(run, /CREATOR_SCRIPT_BUILD_PREFREEZE_GROUNDING_BLOCKED/u);
      assert.equal(scoped.build.checkpoints.editorial.outputReference, null);
      assert.equal(evaluations, 0);
    } else {
      assert.equal((await run()).build.state, "EDITORIAL_COMPILED");
      assert.equal(evaluations, 1);
    }
  }
  console.log("PREFREEZE_GROUNDING_OMISSION=PASS gapped and trimmed highlights cannot support a factual claim");
}

{
  const text = "Assuming all operators comply, the survey projects 240 trips in Bristol in 2024.";
  const source = { ...researchOutput.sources[0], summary: text };
  const hash = value => createHash("sha256").update(value).digest("hex");
  const documentSha256 = hash("<p>" + text + "</p>");
  const rawEnd = text.length + 7;
  const requiredOriginalSources = [{ sourceId: source.sourceId, url: source.url, documentSha256,
    blocks: [{ start: 0, end: text.length, rawStart: 0, rawEnd, sha256: hash(text) }] }];
  const intent = createCreatorResearchIntentFromBrief(
    `Required original source: ${source.url}\nOriginal-source blocks <${source.url}> ${documentSha256} 0-${rawEnd}`,
  );
  const verifiedSnapshot = createCreatorScriptBuildSnapshot({
    ...snapshot, strategy: { ...snapshot.strategy, researchIntent: intent },
  });
  const metadata = { ...buildRecord(), snapshot: verifiedSnapshot,
    idempotencyKey: createCreatorScriptBuildIdempotencyKey({ ownerId, snapshot: verifiedSnapshot }) };
  const paraphrase = "If every operator complies, the survey projects 240 trips for Bristol in 2024.";
  for (const claimText of [text, paraphrase, text.replace("Bristol", "Leeds"), text.replace("240", "420"),
    text.replace("Assuming all operators comply, the", "The"), text + " This caused a new law."]) {
    const scoped = new MemoryRepository(metadata);
    const evaluations = [];
    const { deps } = dependencies(scoped, {
      executeResearch: async () => ({ ...researchOutput, sources: [source], requiredOriginalSources }),
      executeEditorialProposal: async input => ({ proposal: { items: [{
        claim: { text: claimText, claimType: "FACT", propositionKind: "document_assertion",
          origin: { attributedEntity: null, referencedWork: source.url } },
        evidenceSelections: [{ sourceId: source.sourceId, spanId: input.candidateSpans[0].spanId,
          stance: "supports", contextNote: null }],
      }] } }),
      executeEditorialGrounding: async (input, operationId, fixedRecovery) => {
        assert.equal(input.policy, "creator-editorial-source-bound-components-v1");
        assert.equal(input.pairs.length, 1);
        const [pair] = input.pairs;
        const badScope = claimText.includes("Leeds") || claimText.includes("new law");
        const response = {
          plan: { claims: [{ claimId: pair.claimId, components: [claimText] }] },
          assessment: { claims: [{ claimId: pair.claimId, scope: badScope ? "incomplete" : "complete",
            gap: badScope ? "The claim introduces a location or legal result absent from the source." : null,
            components: [{ text: claimText, proof: [{ evidenceId: pair.evidenceId, quote: pair.excerpt, cell: null }] }],
          }] },
        };
        evaluations.push({ input, operationId, fixedRecovery: fixedRecovery ?? null,
          supported: validateEditorialGrounding(input, response).materialSupport.has(pair.claimId) });
        return response;
      },
    });
    const run = () => runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps });
    if (claimText === text || claimText === paraphrase) {
      assert.equal((await run()).build.state, "EDITORIAL_COMPILED");
      assert.equal(evaluations.length, 1);
      assert.equal(evaluations[0].fixedRecovery, null);
      assert.equal(evaluations[0].supported, true);
    } else {
      await assert.rejects(run, /CREATOR_SCRIPT_BUILD_PREFREEZE_GROUNDING_BLOCKED/u);
      assert.equal(scoped.build.checkpoints.editorial.outputReference, null);
      const [initial, recovery] = evaluations;
      assert.equal(evaluations.length, 2);
      assert.equal(initial.fixedRecovery, null);
      assert.equal(initial.supported, false);
      assert.equal(recovery.supported, false);
      assert.equal(recovery.fixedRecovery.policy, FIXED_EDITORIAL_RECOVERY_POLICY);
      assert.deepEqual(recovery.fixedRecovery.priorGaps.map(entry => entry.claimId),
        [initial.input.pairs[0].claimId]);
      assert.deepEqual(recovery.input, initial.input);
      assert.notEqual(recovery.operationId, initial.operationId);
    }
    for (const evaluation of evaluations) {
      const issued = scoped.operations.get(evaluation.operationId);
      assert.equal(issued.state, "COMPLETED");
      assert.equal(issued.operationType, "creator_editorial_grounding_attempt");
      assert.equal(createCreatorScriptBuildOperationId(issued), evaluation.operationId);
    }
    const identities = evaluations.map(evaluation => evaluation.operationId);
    const journalSize = scoped.operations.size;
    await run();
    assert.deepEqual(evaluations.map(evaluation => evaluation.operationId), identities);
    assert.equal(scoped.operations.size, journalSize);
    console.log("SOURCE_BOUND_COMPONENTS_RECEIPT", JSON.stringify({
      claimText, buildState: scoped.build.state, mockedEvaluations: evaluations.map((evaluation, index) => ({
        ordinal: index + 1, operationId: evaluation.operationId, fixed: evaluation.fixedRecovery,
        pairIds: evaluation.input.pairs.map(pair => pair.claimId), supported: evaluation.supported,
      })), repeatedInvocationAddedOperations: 0,
    }));
  }
  console.log("SOURCE_BOUND_COMPONENTS=PASS verbatim and paraphrase; unsupported facts and removed conditions blocked");
}

{
  const url = "https://example.test/schedules";
  const source = { sourceId: "web:" + url, url };
  const html = '<table><tbody><tr><td colspan="2" style="vertical-align:top"><em>Group A</em></td><td colspan="2">Group B</td></tr><tr><td>Phase</td><td>2040</td><td>Phase</td><td>2050</td></tr></tbody></table>';
  const document = content => ({ sourceId: source.sourceId, url, content, contentType: "text/html",
    acquisition: "trusted_fetch", expectedSha256: createHash("sha256").update(content).digest("hex") });
  const [table] = readOriginalSourceHtmlBlocks(document(html)).filter(block => block.text.startsWith('{"columns":'));
  assert(table);
  assert.deepEqual(JSON.parse(table.text), { columns: [["Group A", 2], ["Group B", 2]], rows: [["Phase", "2040", "Phase", "2050"]] });
  const evidence = { evidenceId: "fixture", sourceId: source.sourceId, excerpt: table.text,
    locator: { section: null, page: null, timecodeStartSec: null, timecodeEndSec: null } };
  const verify = (item, htmlBlock) => verifyOriginalSourceEvidence({ source, evidence: item, htmlBlock, document: document(html) });
  assert.equal(verify(evidence, table.locator).state, "source_verified");
  assert.equal(verify({ ...evidence, excerpt: table.text.replace("2040", "2041") }, table.locator).state, "rejected");
  assert.equal(verify(evidence, { ...table.locator, start: table.locator.start + 1 }).state, "rejected");
  for (const invalidTable of [html.replace("vertical-align:top", "display:none"),
      html.replace("<td>2050", '<td rowspan="2">2050'), html.replace("<td>2050</td>", "")]) {
    assert(!readOriginalSourceHtmlBlocks(document(invalidTable)).some(block => block.text.startsWith('{"columns":')));
  }
  const withNote = html.replace("2040", "2040*") + "<p>* Some parties use 2042.</p>";
  const marked = readOriginalSourceHtmlBlocks(document(withNote)).find(block => block.text.startsWith('{"columns":'));
  assert(marked);
  const [note] = JSON.parse(marked.text).notes;
  assert.deepEqual(note.cells, [[0, 1]]);
  assert.match(withNote.slice(note.start, note.end), /Some parties/u);
  assert(!readOriginalSourceHtmlBlocks(document(withNote.replace("* Some", "† Some")))
    .some(block => block.text.startsWith('{"columns":')));
  assert(!readOriginalSourceHtmlBlocks(document(withNote.replace("<p>*", "<p>Other text.</p><p>*")))
    .some(block => block.text.startsWith('{"columns":')));
  console.log("EXACT_ORIGINAL_TABLE=PASS cell binding, attached notes and tamper, hidden, rowspan and ragged negatives");
}

{
  const snippets = ["The assessment projects 4 °C of warming in 2100.", "The scenario has no emissions controls."];
  const pieces = [snippets[0], "The comparison uses no emissions controls."];
  const source = { ...researchOutput.sources[0], summary: snippets.join(" ") };
  const digest = text => createHash("sha256").update(text).digest("hex");
  const receipt = { sourceId: source.sourceId, url: source.url, documentSha256: digest(source.summary),
    blocks: snippets.map((text, index) => {
      const start = index ? snippets[0].length + 1 : 0;
      return { start, end: start + text.length, rawStart: start, rawEnd: start + text.length, sha256: digest(text) };
    }) };
  const graph = {
    version: "0.10H-1B", sources: [source],
    claims: [{ claimId: "fixture-claim", text: pieces.join(" "), claimType: "FACT",
      propositionKind: "world_state", origin: { attributedEntity: null, referencedWork: null } }],
    evidence: snippets.map((excerpt, index) => ({
      evidenceId: "excerpt-" + index, sourceId: source.sourceId, excerpt,
      locator: { page: null, section: null, timecodeStartSec: null, timecodeEndSec: null }, contextNote: null,
    })),
    links: snippets.map((_, index) => ({ claimId: "fixture-claim", evidenceId: "excerpt-" + index, stance: "supports" })),
  };
  const input = createEditorialGroundingInput(graph, [receipt]);
  const report = index => ({
    plan: { claims: [{ claimId: "fixture-claim", components: pieces }] },
    assessment: { claims: [{ claimId: "fixture-claim", scope: "complete", gap: null,
      components: pieces.map((text, part) => {
        const cited = part ? index : 0;
        return { text, proof: [{ evidenceId: "excerpt-" + cited, quote: snippets[cited], cell: null }] };
      }),
    }] },
  });
  const evaluate = sourceReport => projectEditorialGrounding({
    graph, sourceAssessments: [], review: validateEditorialGrounding(input, sourceReport),
  });
  const resolved = evaluate(report(1));
  assert.equal(resolved.blocked.length, 0);
  assert.deepEqual(resolved.graph.claims[0].materialSupport.map(component => component.evidenceIds), [["excerpt-0"], ["excerpt-1"]]);
  assert.equal(evaluate(report(0)).blocked.length, 1, "a genuine projection quote alone cannot cover the comparator");
  const forged = report(1);
  forged.assessment.claims[0].components[1].proof[0].evidenceId = "foreign-excerpt";
  assert.throws(() => evaluate(forged), /GROUNDING_RESPONSE_INVALID/u);
  console.log("VERIFIED_COMPOSITE=PASS two distinct citations required; partial and foreign exact quotes cannot authorize the whole");
}

// An immutable capture receipt must match the explicit format in the frozen
// brief on both fresh work and resume. No editorial dispatch on mismatch.
{
  const hash = value => createHash("sha256").update(value).digest("hex");
  const phrase = "Remembering is reconstructive rather than a literal replay.";
  const url = researchOutput.sources[0].url;
  const raw = Buffer.from("<!doctype html><html><body><p>" + phrase + "</p></body></html>");
  const documentSha256 = hash(raw);
  const acquiredAt = "2026-12-10T00:00:00.000Z";
  const v1 = { format: "html-capture-v1", url, acquiredAt, contentType: "text/html; charset=utf-8",
    documentSha256, downloadedBase64: raw.toString("base64") };
  v1.captureSha256 = hash(serializeHtmlSourceCapture(v1));
  const v2 = createHtmlSourceCaptureV2(raw, { url, acquiredAt, documentSha256 });
  const formatCases = [
    { receipt: v1, selected: v1.format, valid: true },
    { receipt: v2, selected: v2.format, valid: true },
    { receipt: v2, selected: v1.format, valid: false },
    { receipt: v1, selected: v2.format, valid: false },
    { receipt: v2, selected: v2.format, missing: true, valid: false },
  ];
  let checked = 0;
  for (const state of ["REQUESTED", "SNAPSHOTTED", "RESEARCH_READY"]) {
    for (const item of formatCases) {
      const capture = item.receipt;
      const document = rehydrateHtmlSourceCapture(url, documentSha256, capture);
      const block = readOriginalSourceHtmlBlocks(document).find(x => x.text === phrase);
      assert(block);
      const source = { ...researchOutput.sources[0], sourceId: document.sourceId, summary: phrase };
      const requiredOriginalSources = [{ sourceId: source.sourceId, url, documentSha256,
        htmlCapture: capture, blocks: [{ start: 0, end: phrase.length,
          rawStart: block.locator.start, rawEnd: block.locator.end, sha256: hash(phrase) }] }];
      const intent = createCreatorResearchIntentFromBrief(
        "Required original source: " + url + "\nOriginal-source blocks <" + url + "> " +
        documentSha256 + " " + item.selected + " " + capture.captureSha256 + " " +
        block.locator.start + "-" + block.locator.end);
      const selected = createCreatorScriptBuildSnapshot({ ...snapshot,
        strategy: { ...snapshot.strategy, researchIntent: intent } });
      const output = { ...researchOutput, sources: [source],
        lanes: researchOutput.lanes.map(lane => ({ ...lane, sourceIds: [source.sourceId] })),
        ...(item.missing ? {} : { requiredOriginalSources }) };
      const initial = { ...buildRecord(state), snapshot: selected,
        idempotencyKey: createCreatorScriptBuildIdempotencyKey({ ownerId, snapshot: selected }) };
      if (state !== "REQUESTED") {
        initial.checkpoints = { research: {
          checkpointId: createCreatorScriptBuildCheckpointId({ buildId, stage: "research", contractVersion: "creator-script-build-research-checkpoint-v1" }),
          stage: "research", status: "COMPLETED", contractVersion: "creator-script-build-research-checkpoint-v1",
          operationId: null, outputReference: { version: "0.19E2A-research-checkpoint-output-v1", result: output },
          diagnostics: {}, startedAt: revision, completedAt: revision,
        } };
      }
      const repository = new MemoryRepository(initial);
      let researchCalls = 0, editorialCalls = 0;
      const { deps } = dependencies(repository, {
        executeResearch: async () => { researchCalls++; return output; },
        executeEditorialProposal: async input => {
          editorialCalls++;
          const span = input.candidateSpans.find(x => x.sourceId === source.sourceId);
          assert(span);
          return { proposal: { items: [{
            claim: { text: phrase, claimType: "FACT", propositionKind: "world_state",
              origin: { attributedEntity: null, referencedWork: null } },
            evidenceSelections: [{ sourceId: source.sourceId, spanId: span.spanId, stance: "supports", contextNote: null }],
          }] } };
        },
      });
      const run = () => runCreatorScriptBuildResearchEditorialCoordinator({ ownerId, buildId, dependencies: deps });
      if (item.valid) {
        assert.equal((await run()).build.state, "EDITORIAL_COMPILED");
        assert.equal(editorialCalls, 1);
      } else {
        await assert.rejects(run, /RESEARCH_RESULT_INVALID|REQUIRED_SOURCE_RECEIPT_MISSING/u);
        assert.equal(editorialCalls, 0);
      }
      assert.equal(researchCalls, state === "REQUESTED" ? 1 : 0);
      checked++;
    }
  }
  console.log("M2_IMMUTABLE_CAPTURE_PLAN_AND_RESUME=" + checked + "/" + checked + " PASS");
}

console.log("Stage 0.19E2A research/editorial coordinator regression passed.");
