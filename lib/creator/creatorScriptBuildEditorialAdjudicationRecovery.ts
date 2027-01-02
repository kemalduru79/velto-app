import { CLAIM_PROPOSITION_AUTHORITY_VERSION } from "../research/claimPropositionAuthority.ts";
import { createHash } from "node:crypto";
import {
  canonicalCreatorScriptBuildJson,
  createCreatorScriptBuildOperationId,
  createCreatorScriptBuildFailure,
  type CreatorScriptBuildJson,
  type CreatorScriptBuildRecord,
} from "./creatorScriptBuild.ts";
import {
  CreatorScriptBuildCoordinatorBlockedError,
  CreatorScriptBuildStageExecutionError,
  CREATOR_SCRIPT_BUILD_EDITORIAL_OPERATION_CONTRACT_VERSION,
  CREATOR_SCRIPT_BUILD_EDITORIAL_OPERATION_TYPE,
} from "./creatorScriptBuildResearchEditorialCoordinator.ts";
import type { CreatorScriptBuildRepository } from "../persistence/creatorScriptBuilds/types.ts";

export const CREATOR_SCRIPT_BUILD_EDITORIAL_ADJUDICATION_POLICY_VERSION =
  "creator-script-build-editorial-adjudication-recovery-v3" as const;

type Step = {
  kind: "proposal" | "adjudication" | "grounding";
  ordinal: 1 | 2;
  authority: CreatorScriptBuildJson;
  priorRejection: CreatorScriptBuildJson | null;
  firstGroundingAuthority?: CreatorScriptBuildJson;
  proposalWireVersion?: "support-reference-v1";
};
export type CreatorScriptBuildEditorialRecoveryContext = {
  buildId: string;
  runStep: (step: Step, execute: (operationId: string, wireVersion?: "support-reference-v1") => Promise<CreatorScriptBuildJson>) => Promise<CreatorScriptBuildJson>;
};

export function createCreatorScriptBuildEditorialRecoveryContext(input: {
  repository: CreatorScriptBuildRepository;
  build: CreatorScriptBuildRecord;
  parentOperationId: string;
  assertAuthority: () => Promise<void>;
}) {
  const canonicalWireJson = (value: unknown) =>
    canonicalCreatorScriptBuildJson(JSON.parse(JSON.stringify(value)));
  const stepText = ({ kind, ordinal, authority, priorRejection }: Step) =>
    canonicalWireJson({
      policyVersion: CREATOR_SCRIPT_BUILD_EDITORIAL_ADJUDICATION_POLICY_VERSION,
      reconciliationVersion: CLAIM_PROPOSITION_AUTHORITY_VERSION,
      buildId: input.build.buildId, parentOperationId: input.parentOperationId,
      kind, ordinal, authority, priorRejection,
    });
  const identity = (step: Step) => {
    const canonical = stepText(step);
    return {
      ownerId: input.build.ownerId, buildId: input.build.buildId, stage: "editorial" as const,
      operationType: `creator_editorial_${step.kind}_attempt`,
      semanticFingerprint: createHash("sha256").update(canonical).digest("hex"),
      contractVersion: CREATOR_SCRIPT_BUILD_EDITORIAL_ADJUDICATION_POLICY_VERSION,
      editorialChild: {
        parentOperationId: input.parentOperationId,
        stepCanonicalJson: canonical,
        firstStepCanonicalJson: step.firstGroundingAuthority === undefined ? undefined : stepText({
          kind: "grounding", ordinal: 1, authority: step.firstGroundingAuthority, priorRejection: null,
        }),
      },
    };
  };

  const guarded = async <Value>(call: () => Promise<Value>, operationId: string): Promise<Value> => {
    try {
      return await call();
    } catch (error) {
      const code = error instanceof Error ? error.message.split(":").at(-1) : undefined;
      if (code && [
        "CREATOR_SCRIPT_BUILD_EDITORIAL_LEGACY_RECONCILIATION_REQUIRED",
        "CREATOR_SCRIPT_BUILD_EDITORIAL_LOGICAL_SLOT_CONFLICT",
        "CREATOR_SCRIPT_BUILD_EDITORIAL_SLOT_RECONCILIATION_REQUIRED",
        "CREATOR_SCRIPT_BUILD_EDITORIAL_FIRST_GROUNDING_INVALID",
        "CREATOR_SCRIPT_BUILD_EDITORIAL_FIRST_GROUNDING_UNPROVEN",
        "CREATOR_SCRIPT_BUILD_EDITORIAL_PARENT_IDENTITY_INVALID",
      ].includes(code)) {
        throw new CreatorScriptBuildCoordinatorBlockedError({ code, buildId: input.build.buildId, operationId });
      }
      throw error;
    }
  };

  const requireParent = async (grounding: boolean) => {
    const parent = await input.repository.getOperationForOwner(
      input.parentOperationId, input.build.buildId, input.build.ownerId,
    );
    if (!parent || parent.operationId !== input.parentOperationId ||
        parent.buildId !== input.build.buildId || parent.ownerId !== input.build.ownerId ||
        parent.stage !== "editorial" || parent.operationType !== CREATOR_SCRIPT_BUILD_EDITORIAL_OPERATION_TYPE ||
        parent.contractVersion !== CREATOR_SCRIPT_BUILD_EDITORIAL_OPERATION_CONTRACT_VERSION ||
        (parent.state !== "COMPLETED" && (grounding || parent.state !== "PENDING")) ||
        createCreatorScriptBuildOperationId(parent) !== parent.operationId) {
      throw new CreatorScriptBuildStageExecutionError({
        category: "MODEL_CONTRACT",
        code: "CREATOR_SCRIPT_BUILD_EDITORIAL_PARENT_IDENTITY_INVALID",
        retryability: "NON_RETRYABLE",
      });
    }
  };
  const context: CreatorScriptBuildEditorialRecoveryContext = {
    buildId: input.build.buildId,
    runStep: async (step, execute) => {
      await input.assertAuthority();
      const request = identity(step);
      const operationId = createCreatorScriptBuildOperationId(request);
      const { operation, created } = await guarded(() => input.repository.requestOperation(request), operationId);
      if (operation.operationId !== operationId || operation.semanticFingerprint !== request.semanticFingerprint ||
          operation.contractVersion !== request.contractVersion || operation.operationType !== request.operationType ||
          operation.buildId !== request.buildId || operation.ownerId !== request.ownerId || operation.stage !== request.stage) {
        throw new CreatorScriptBuildStageExecutionError({ category: "MODEL_CONTRACT",
          code: "CREATOR_SCRIPT_BUILD_EDITORIAL_CHILD_IDENTITY_INVALID", retryability: "NON_RETRYABLE" });
      }
      if (operation.state === "COMPLETED") {
        const stored = operation.resultReference as { policyVersion?: string; fingerprint?: string; outcome?: CreatorScriptBuildJson } | null;
        if (stored?.policyVersion !== request.contractVersion || stored.fingerprint !== request.semanticFingerprint || stored.outcome == null) {
          throw new CreatorScriptBuildStageExecutionError({ category: "MODEL_CONTRACT",
            code: "CREATOR_SCRIPT_BUILD_EDITORIAL_CHILD_RESULT_INVALID", retryability: "NON_RETRYABLE" });
        }
        return stored.outcome;
      }
      if (operation.state === "FAILED") {
        throw new CreatorScriptBuildStageExecutionError({ category: operation.failure?.category || "MODEL_CONTRACT",
          code: operation.failure?.code || "CREATOR_SCRIPT_BUILD_EDITORIAL_CHILD_FAILED",
          retryability: "NON_RETRYABLE", diagnostics: operation.failure?.diagnostics });
      }
      if (!created || operation.state === "OUTCOME_UNCERTAIN") {
        throw new CreatorScriptBuildCoordinatorBlockedError({ code: "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED",
          buildId: input.build.buildId, operationId });
      }
      await input.assertAuthority();
      const scope = {
        ownerId: request.ownerId, buildId: request.buildId, parentOperationId: input.parentOperationId, operationId,
      };
      let wireVersion: "support-reference-v1" | undefined;
      if (step.proposalWireVersion !== undefined) {
        if (step.kind !== "proposal" || step.ordinal !== 1 || !input.repository.admitVersionedEditorialProposalDispatch) {
          throw new CreatorScriptBuildCoordinatorBlockedError({ code: "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED",
            buildId: input.build.buildId, operationId });
        }
        wireVersion = await guarded(() => input.repository.admitVersionedEditorialProposalDispatch!(scope), operationId);
        if (wireVersion !== step.proposalWireVersion) {
          throw new CreatorScriptBuildCoordinatorBlockedError({ code: "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED",
            buildId: input.build.buildId, operationId });
        }
      } else {
        await guarded(() => input.repository.admitEditorialChildDispatch(scope), operationId);
      }
      let outcome: CreatorScriptBuildJson;
      try {
        outcome = await execute(operationId, wireVersion);
      } catch (error) {
        if (error instanceof CreatorScriptBuildCoordinatorBlockedError) throw error;
        const classified = error instanceof CreatorScriptBuildStageExecutionError ? error :
          new CreatorScriptBuildStageExecutionError({ category: "PROVIDER",
            code: "CREATOR_SCRIPT_BUILD_EDITORIAL_CHILD_OUTCOME_UNCLASSIFIED", retryability: "UNKNOWN_OUTCOME" });
        const uncertain = classified.retryability === "UNKNOWN_OUTCOME";
        await guarded(() => input.repository.transitionOperation({ ...request, operationId, expectedState: "PENDING",
          nextState: uncertain ? "OUTCOME_UNCERTAIN" : "FAILED",
          failure: createCreatorScriptBuildFailure({ category: classified.category, code: classified.code,
            stage: "editorial", operationId, retryability: classified.retryability, diagnostics: { ...classified.diagnostics } }),
        }), operationId);
        if (uncertain) throw new CreatorScriptBuildCoordinatorBlockedError({
          code: "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED", buildId: input.build.buildId, operationId });
        throw classified;
      }
      await guarded(() => input.repository.transitionOperation({ ...request, operationId, expectedState: "PENDING",
        nextState: "COMPLETED",
        editorialChild: {
          parentOperationId: input.parentOperationId,
          outcomeCanonicalJson: canonicalWireJson(outcome),
        },
        resultReference: { policyVersion: request.contractVersion, fingerprint: request.semanticFingerprint, outcome },
      }), operationId);
      await input.assertAuthority();
      return outcome;
    },
  };
  return {
    context,
    canResume: async (authority: CreatorScriptBuildJson) => {
      await requireParent(false);
      const request = identity({ kind: "proposal", ordinal: 1, authority, priorRejection: null });
      const operation = await input.repository.getOperationForOwner(createCreatorScriptBuildOperationId(request), input.build.buildId, input.build.ownerId);
      return operation?.state === "COMPLETED";
    },
  };
}
