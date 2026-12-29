import { createHash } from "node:crypto";
import { canonicalCreatorScriptBuildJson, createCreatorScriptBuildOperationId, createCreatorScriptBuildFailure,
  type CreatorScriptBuildJson, type CreatorScriptBuildRecord, type CreatorScriptBuildOperation } from "./creatorScriptBuild.ts";
import { CreatorScriptBuildCoordinatorBlockedError, CreatorScriptBuildStageExecutionError } from "./creatorScriptBuildResearchEditorialCoordinator.ts";
import type { CreatorScriptBuildRepository } from "../persistence/creatorScriptBuilds/types.ts";
import { FINAL_SEMANTIC_REVIEW_VERSION, FINAL_SEMANTIC_REVIEW_OPERATION, validateFinalSemanticReview,
  type FinalSemanticReviewExecutor, type FinalSemanticReviewInput } from "./creatorScriptBuildFinalSemanticReview.ts";

type Scope = { build: CreatorScriptBuildRecord; value: FinalSemanticReviewInput;
  repository: CreatorScriptBuildRepository };
function identity({ build, value }: Scope) {
  const semanticFingerprint = createHash("sha256").update(canonicalCreatorScriptBuildJson({
    policy: FINAL_SEMANTIC_REVIEW_VERSION, ownerId: build.ownerId, projectId: build.projectId,
    buildId: build.buildId, projectRevision: build.snapshot.expectedProjectRevision,
    strategyFingerprint: build.snapshot.strategyFingerprint, value,
  })).digest("hex");
  const request = { ownerId: build.ownerId, buildId: build.buildId, stage: "acceptance" as const,
    operationType: FINAL_SEMANTIC_REVIEW_OPERATION, semanticFingerprint, contractVersion: FINAL_SEMANTIC_REVIEW_VERSION };
  return { request, operationId: createCreatorScriptBuildOperationId(request) };
}
function blocked(build: CreatorScriptBuildRecord, operationId: string, code: string): never {
  throw new CreatorScriptBuildCoordinatorBlockedError({ buildId: build.buildId, operationId, code });
}
function assertIdentity(scope: Scope, operation: CreatorScriptBuildOperation | null) {
  const {request, operationId} = identity(scope);
  if (!operation || operation.operationId !== operationId || operation.ownerId !== request.ownerId || operation.buildId !== request.buildId ||
      operation.stage !== request.stage || operation.operationType !== request.operationType ||
      operation.semanticFingerprint !== request.semanticFingerprint || operation.contractVersion !== request.contractVersion) {
    return blocked(scope.build,operationId,"CREATOR_SCRIPT_BUILD_FINAL_SEMANTIC_RECEIPT_INVALID");
  }
  return operation;
}
function readReceipt(scope: Scope, operation: CreatorScriptBuildOperation) {
  const {request,operationId} = identity(scope);
  const stored = operation.resultReference as {policy?: string; fingerprint?: string; outcome?: unknown} | null;
  if (operation.state !== "COMPLETED" || stored?.policy !== request.contractVersion || stored.fingerprint !== request.semanticFingerprint) {
    return blocked(scope.build,operationId,"CREATOR_SCRIPT_BUILD_FINAL_SEMANTIC_RECEIPT_INVALID");
  }
  try { return validateFinalSemanticReview(scope.value,stored.outcome); }
  catch { return blocked(scope.build,operationId,"CREATOR_SCRIPT_BUILD_FINAL_SEMANTIC_RECEIPT_INVALID"); }
}

/** Exactly one durable logical operation. No replay of pending or uncertain outcomes. */
export async function ensureFinalSemanticReview(scope: Scope & { execute?: FinalSemanticReviewExecutor; assertAuthority: () => Promise<void> }) {
  const { request, operationId } = identity(scope);
  await scope.assertAuthority();
  if (!scope.execute) return blocked(scope.build,operationId,"CREATOR_SCRIPT_BUILD_FINAL_SEMANTIC_EXECUTOR_REQUIRED");
  const { operation: raw, created } = await scope.repository.requestOperation(request);
  const operation = assertIdentity(scope,raw);
  if (operation.state === "COMPLETED") {
    const result = readReceipt(scope,operation);
    await scope.assertAuthority();
    return result;
  }
  if (operation.state === "FAILED") return blocked(scope.build,operationId,operation.failure?.code || "CREATOR_SCRIPT_BUILD_FINAL_SEMANTIC_FAILED");
  if (!created || operation.state !== "PENDING") return blocked(scope.build,operationId,"CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED");
  let rawReview: unknown;
  try { rawReview = await scope.execute(structuredClone(scope.value),operationId); }
  catch (error) {
    const known = error instanceof CreatorScriptBuildStageExecutionError ? error : null;
    const retryability = known?.retryability || "UNKNOWN_OUTCOME";
    const uncertain = retryability === "UNKNOWN_OUTCOME";
    const code = known?.code || "CREATOR_SCRIPT_BUILD_FINAL_SEMANTIC_OUTCOME_UNCLASSIFIED";
    await scope.repository.transitionOperation({ ...request, operationId, expectedState: "PENDING", nextState: uncertain ? "OUTCOME_UNCERTAIN" : "FAILED",
      failure: createCreatorScriptBuildFailure({category: known?.category || "PROVIDER", code, stage: "acceptance", retryability, operationId}) });
    return blocked(scope.build,operationId,uncertain ? "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED" : code);
  }
  let review: ReturnType<typeof validateFinalSemanticReview>;
  try { review = validateFinalSemanticReview(scope.value,rawReview); }
  catch {
    const code = "CREATOR_SCRIPT_BUILD_FINAL_SEMANTIC_REVIEW_INVALID";
    await scope.repository.transitionOperation({ ...request, operationId, expectedState: "PENDING", nextState: "FAILED",
      failure: createCreatorScriptBuildFailure({category: "MODEL_CONTRACT",code,stage:"acceptance",retryability:"NON_RETRYABLE",operationId}) });
    return blocked(scope.build,operationId,code);
  }
  const outcome = JSON.parse(canonicalCreatorScriptBuildJson({units:review.units})) as CreatorScriptBuildJson;
  const completed = await scope.repository.transitionOperation({ ...request, operationId, expectedState: "PENDING", nextState: "COMPLETED",
    resultReference: {policy:request.contractVersion, fingerprint:request.semanticFingerprint,outcome} });
  const checked = readReceipt(scope,assertIdentity(scope,completed));
  if (canonicalCreatorScriptBuildJson(checked) !== canonicalCreatorScriptBuildJson(review)) return blocked(scope.build,operationId,"CREATOR_SCRIPT_BUILD_FINAL_SEMANTIC_RECEIPT_INVALID");
  await scope.assertAuthority();
  return checked;
}

/** Installation requires the receipt for this exact final text and scope, without a new model call. */
export async function assertFinalSemanticReceipt(scope: Scope) {
  const {operationId} = identity(scope);
  const operation = assertIdentity(scope,await scope.repository.getOperationForOwner(operationId,scope.build.buildId,scope.build.ownerId));
  const review = readReceipt(scope,operation);
  if (!review.accepted) return blocked(scope.build,operationId,"CREATOR_SCRIPT_BUILD_FINAL_SEMANTIC_REJECTED");
  return review;
}
