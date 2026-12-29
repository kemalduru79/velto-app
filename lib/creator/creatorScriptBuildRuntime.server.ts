import { createHash } from "node:crypto";
import {
  applyBuildEditorialReview,
  CREATOR_BUILD_EDITORIAL_REVIEW_VERSION,
  hasLegacyBuildEditorialReview,
  reviewForBuild,
  type CreatorBuildEditorialReview,
  type CreatorEditorialReviewDecision,
} from "./creatorScriptBuildEditorialReview.ts";
import {normalizeCreatorScriptBuildAuthorityResultFromCheckpoint} from "./creatorScriptBuildAuthorityCoordinator.ts";
import {
  creatorScriptBuildIsTerminal,
  canonicalCreatorScriptBuildJson,
  type CreatorScriptBuildRecord,
  type CreatorScriptBuildSnapshot,
} from "./creatorScriptBuild.ts";
import {
  runCreatorScriptBuildResearchEditorialCoordinator,
  type CreatorScriptBuildEditorialProposalExecutor,
  type CreatorScriptBuildResearchExecutor,
} from "./creatorScriptBuildResearchEditorialCoordinator.ts";
import {
  runCreatorScriptBuildAuthorityCoordinator,
  type CreatorScriptBuildPrimaryAcquisitionExecutor,
  type CreatorScriptBuildPrimarySelectionExecutor,
} from "./creatorScriptBuildAuthorityCoordinator.ts";
import {
  runCreatorScriptBuildScriptGenerationCoordinator,
  generationInputFromCheckpoint,
  type CreatorScriptBuildScriptGenerationExecutor,
} from "./creatorScriptBuildScriptGenerationCoordinator.ts";
import {
  runCreatorScriptBuildScriptRepairCoordinator,
  type CreatorScriptBuildScriptRepairExecutor,
} from "./creatorScriptBuildScriptRepairCoordinator.ts";
import {
  normalizeCreatorScriptBuildAcceptedResultAuthority,
  runCreatorScriptBuildAcceptanceCoordinator,
} from "./creatorScriptBuildAcceptanceCoordinator.ts";
import {
  normalizeCreatorScriptBuildPersistenceCheckpoint,
  runCreatorScriptBuildPersistenceCoordinator,
} from "./creatorScriptBuildPersistenceCoordinator.ts";
import {
  getCurrentCreatorProjectRevision,
} from "./creatorScriptBuildSnapshot.server.ts";
import type {
  CreatorScriptBuildRepository,
  RequestCreatorScriptBuildResult,
} from "../persistence/creatorScriptBuilds/types.ts";
import type {
  ProjectRepository,
} from "../persistence/projects/types.ts";

import type { CreatorScriptBuildEditorialGroundingExecutor } from "./creatorScriptBuildEditorialGrounding.ts";
import { createFinalSemanticReviewInput, type FinalSemanticReviewExecutor } from "./creatorScriptBuildFinalSemanticReview.ts";
import { assertFinalSemanticReceipt } from "./creatorScriptBuildFinalSemanticReviewJournal.ts";

export type CreatorScriptBuildProviderExecutors = Readonly<{
  executeResearch: CreatorScriptBuildResearchExecutor;
  executeEditorialProposal: CreatorScriptBuildEditorialProposalExecutor;
  executeEditorialGrounding?: CreatorScriptBuildEditorialGroundingExecutor;
  executePrimaryAcquisition: CreatorScriptBuildPrimaryAcquisitionExecutor;
  executePrimaryCoverageSelection: CreatorScriptBuildPrimarySelectionExecutor;
  executeScriptGeneration: CreatorScriptBuildScriptGenerationExecutor;
  executeScriptRepair: CreatorScriptBuildScriptRepairExecutor;
  executeFinalSemanticReview?: FinalSemanticReviewExecutor;
}>;

export type CreatorScriptBuildRuntimeCoordinatorRunners = Readonly<{
  researchEditorial: typeof runCreatorScriptBuildResearchEditorialCoordinator;
  authority: typeof runCreatorScriptBuildAuthorityCoordinator;
  generation: typeof runCreatorScriptBuildScriptGenerationCoordinator;
  repair: typeof runCreatorScriptBuildScriptRepairCoordinator;
  acceptance: typeof runCreatorScriptBuildAcceptanceCoordinator;
  persistence: typeof runCreatorScriptBuildPersistenceCoordinator;
}>;

export type CreatorScriptBuildRuntimeDependencies = Readonly<{
  buildRepository: CreatorScriptBuildRepository;
  projectRepository: Pick<ProjectRepository, "getForOwner">;
  providers: CreatorScriptBuildProviderExecutors;
  runners?: Partial<CreatorScriptBuildRuntimeCoordinatorRunners>;
  now?: () => string;
}>;

export type CreatorScriptBuildStatusProjection = Readonly<{
  success: true;
  version: "0.19E5A";
  buildId: string;
  state: CreatorScriptBuildRecord["state"];
  terminal: boolean;
  disposition: string | null;
  failure: Readonly<{
    category: string;
    code: string;
    retryability: string;
  }> | null;
  projectUpdatedAt?: string;
  editorialReview?: CreatorBuildEditorialReview;
  creatorScript?: unknown;
  draftFingerprint?: string;
  persistence?: Readonly<{ installedProjectRevision: string }>;
}>;

const defaultRunners: CreatorScriptBuildRuntimeCoordinatorRunners = {
  researchEditorial: runCreatorScriptBuildResearchEditorialCoordinator,
  authority: runCreatorScriptBuildAuthorityCoordinator,
  generation: runCreatorScriptBuildScriptGenerationCoordinator,
  repair: runCreatorScriptBuildScriptRepairCoordinator,
  acceptance: runCreatorScriptBuildAcceptanceCoordinator,
  persistence: runCreatorScriptBuildPersistenceCoordinator,
};

function acceptedDraft(build: CreatorScriptBuildRecord) {
  const authority = normalizeCreatorScriptBuildAcceptedResultAuthority({
    value: build.resultAuthority,
    snapshot: build.snapshot,
  });
  const decision = generationInputFromCheckpoint(build).editorialReviewDecision;
  applyBuildEditorialReview({
    buildId: build.buildId,
    snapshot: build.snapshot,
    authority: normalizeCreatorScriptBuildAuthorityResultFromCheckpoint(
      build.checkpoints.authority?.outputReference || null,
    ),
    decision,
  });
  const fingerprint = createHash("sha256").update(canonicalCreatorScriptBuildJson({
    version: "creator-script-build-draft-install-v1",
    buildId: build.buildId,
    ownerId: build.ownerId,
    projectId: build.projectId,
    expectedProjectRevision: build.snapshot.expectedProjectRevision,
    decision,
    authority: build.resultAuthority,
  })).digest("hex");
  return { authority, fingerprint };
}

function boundedFailure(build: CreatorScriptBuildRecord) {
  return build.failure
    ? {
        category: build.failure.category,
        code: build.failure.code,
        retryability: build.failure.retryability,
      }
    : null;
}

export function createCreatorScriptBuildRuntime(
  dependencies: CreatorScriptBuildRuntimeDependencies,
) {
  const runners = { ...defaultRunners, ...(dependencies.runners || {}) };
  const getCurrentProjectRevision = (input: {
    ownerId: string;
    projectId: string;
  }) => getCurrentCreatorProjectRevision({
    ...input,
    projectRepository: dependencies.projectRepository,
  });
  const common = {
    repository: dependencies.buildRepository,
    getCurrentProjectRevision,
    ...(dependencies.now ? { now: dependencies.now } : {}),
  };

  const getForOwner = async (ownerId: string, buildId: string) => {
    const build = await dependencies.buildRepository.getForOwner(buildId, ownerId);
    if (!build) throw new Error("CREATOR_SCRIPT_BUILD_NOT_FOUND");
    return build;
  };

  const status = async (input: {
    ownerId: string;
    buildId: string;
    disposition?: string | null;
  }): Promise<CreatorScriptBuildStatusProjection> => {
    const build = await getForOwner(input.ownerId, input.buildId);
    const projection: CreatorScriptBuildStatusProjection = {
      success: true,
      version: "0.19E5A",
      buildId: build.buildId,
      state: build.state,
      terminal: creatorScriptBuildIsTerminal(build.state),
      disposition: input.disposition || null,
      failure: boundedFailure(build),
    };
    if (build.state === "AUTHORITY_RESOLVED") return {...projection,editorialReview:reviewForBuild(build)};
    if (build.state !== "PERSISTED") return projection;

    const authority = normalizeCreatorScriptBuildAcceptedResultAuthority({
      value: build.resultAuthority,
      snapshot: build.snapshot,
    });
    const persistence = normalizeCreatorScriptBuildPersistenceCheckpoint({
      build,
      authority,
    });
    return {
      ...projection,
      creatorScript: authority.acceptance.script,
      persistence: {
        installedProjectRevision: persistence.installedProjectRevision,
      },
    };
  };

  const request = async (input: {
    ownerId: string;
    snapshot: CreatorScriptBuildSnapshot;
  }): Promise<RequestCreatorScriptBuildResult> => {
    const requested = await dependencies.buildRepository.request(input);
    if (requested.created || !hasLegacyBuildEditorialReview(requested.build)) return requested;

    // Keep the old record and all its checkpoints. Only a retry of an actual
    // legacy draft gets a fresh, deterministic snapshot identity.
    const snapshot = Object.freeze({
      ...input.snapshot,
      contractVersions: Object.freeze({
        ...input.snapshot.contractVersions,
        creatorScriptEditorialReviewRecovery: CREATOR_BUILD_EDITORIAL_REVIEW_VERSION,
      }),
    });
    return dependencies.buildRepository.request({ ownerId: input.ownerId, snapshot });
  };

  const advance = async (input: { ownerId: string; buildId: string; editorialReviewDecision?: CreatorEditorialReviewDecision; draftOnly?: boolean }) => {
    const initial = await getForOwner(input.ownerId, input.buildId);
    if (input.draftOnly && initial.state==="PERSISTED")throw Error("CREATOR_EDITORIAL_DRAFT_ALREADY_INSTALLED");
    if (creatorScriptBuildIsTerminal(initial.state)) {
      return status({
        ...input,
        disposition: "TERMINAL_NOOP",
      });
    }

    if (["AUTHORITY_RESOLVED","SCRIPT_GENERATED","REPAIRING","ACCEPTED"].includes(initial.state)) {
      const revision=await getCurrentProjectRevision({ownerId:input.ownerId,projectId:initial.projectId});
      if(revision!==initial.snapshot.expectedProjectRevision)throw Error("PROJECT_STALE");
      if (hasLegacyBuildEditorialReview(initial)) throw Error("CREATOR_EDITORIAL_DRAFT_REBUILD_REQUIRED");
      const view=reviewForBuild(initial);
      if(!input.editorialReviewDecision)return {...await status(input),disposition:"EDITORIAL_REVIEW_REQUIRED",editorialReview:view};
      applyBuildEditorialReview({buildId:initial.buildId,snapshot:initial.snapshot,authority:normalizeCreatorScriptBuildAuthorityResultFromCheckpoint(initial.checkpoints.authority?.outputReference||null),decision:input.editorialReviewDecision});
      if(initial.state!=="AUTHORITY_RESOLVED"){
        const generationInput=generationInputFromCheckpoint(initial);
        if(canonicalCreatorScriptBuildJson(generationInput.editorialReviewDecision)!==canonicalCreatorScriptBuildJson(input.editorialReviewDecision))throw Error("CREATOR_EDITORIAL_REVIEW_INVALID_OR_STALE");
      }
      if(initial.state==="ACCEPTED"){
        const { authority, fingerprint } = acceptedDraft(initial);
        const projection = await status(input);
        if (projection.state !== "ACCEPTED") return projection;
        return {
          ...projection,
          terminal: true,
          disposition: "DRAFT_READY",
          creatorScript: authority.acceptance.script,
          draftFingerprint: fingerprint,
        };
      }
    }
    let result: { build: CreatorScriptBuildRecord };
    try {
      switch (initial.state) {
      case "REQUESTED":
      case "SNAPSHOTTED":
      case "RESEARCH_READY":
        result = await runners.researchEditorial({
          ...input,
          dependencies: {
            ...common,
            executeResearch: dependencies.providers.executeResearch,
            executeEditorialProposal: dependencies.providers.executeEditorialProposal,
            executeEditorialGrounding: dependencies.providers.executeEditorialGrounding,
          },
        });
        break;
      case "EDITORIAL_COMPILED":
        result = await runners.authority({
          ...input,
          dependencies: {
            ...common,
            executePrimaryAcquisition:
              dependencies.providers.executePrimaryAcquisition,
            executePrimaryCoverageSelection:
              dependencies.providers.executePrimaryCoverageSelection,
          },
        });
        break;
      case "AUTHORITY_RESOLVED":
        result = await runners.generation({
          ...input,
          dependencies: {
            ...common,
            executeScriptGeneration:
              dependencies.providers.executeScriptGeneration,
          },
        });
        break;
      case "SCRIPT_GENERATED":
      case "REPAIRING": {
        result = await runners.repair({
          ...input,
          dependencies: {
            ...common,
            executeScriptRepair: dependencies.providers.executeScriptRepair,
          },
        });
        const repaired = await getForOwner(input.ownerId, input.buildId);
        if (repaired.state === "SCRIPT_GENERATED" || repaired.state === "REPAIRING") {
          result = await runners.acceptance({
            ...input,
            dependencies: { ...common, executeFinalSemanticReview: dependencies.providers.executeFinalSemanticReview },
          });
        }
        break;
      }
        default:
          return status({ ...input, disposition: "TERMINAL_NOOP" });
      }
    } catch (error) {
      const current = await dependencies.buildRepository.getForOwner(
        input.buildId,
        input.ownerId,
      );
      if (current && creatorScriptBuildIsTerminal(current.state)) {
        return status({ ...input, disposition: "TERMINAL_AFTER_ADVANCE" });
      }
      throw error;
    }
    return status({
      ...input,
      disposition: result.build.state === initial.state
        ? "REUSED_DURABLE_RESULT"
        : "ADVANCED",
    });
  };

  const install = async (input: {
    ownerId: string;
    buildId: string;
    projectId: string;
    draftFingerprint: string;
  }) => {
    const initial = await getForOwner(input.ownerId, input.buildId);
    if (initial.projectId !== input.projectId) throw Error("CREATOR_SCRIPT_BUILD_NOT_FOUND");
    if (initial.state === "STALE") throw Error("PROJECT_STALE");
    if (hasLegacyBuildEditorialReview(initial)) throw Error("CREATOR_EDITORIAL_DRAFT_REBUILD_REQUIRED");
    if (
      (initial.state !== "ACCEPTED" && initial.state !== "PERSISTED") ||
      acceptedDraft(initial).fingerprint !== input.draftFingerprint
    ) {
      throw Error("CREATOR_SCRIPT_BUILD_INSTALL_STATE_INVALID");
    }
    if (initial.state === "PERSISTED") {
      return status({ ...input, disposition: "INSTALL_REPLAYED" });
    }
    // Previously installed drafts are untouched; a not-yet-installed draft must carry an exact
    // successful semantic receipt. No provider calls or implicit acceptance during installation.
    await assertFinalSemanticReceipt({ build: initial, repository: dependencies.buildRepository,
      value: createFinalSemanticReviewInput(acceptedDraft(initial).authority.acceptance.script, generationInputFromCheckpoint(initial)) });
    try {
      await runners.persistence({
        ownerId: input.ownerId,
        buildId: input.buildId,
        dependencies: {
          buildRepository: dependencies.buildRepository,
          projectRepository: dependencies.projectRepository,
          ...(dependencies.now ? { now: dependencies.now } : {}),
        },
      });
    } catch (error) {
      // A competing retry may already have installed these exact reviewed bytes.
      const current = await getForOwner(input.ownerId, input.buildId);
      if (current.state !== "PERSISTED" ||
          acceptedDraft(current).fingerprint !== input.draftFingerprint) throw error;
      return status({ ...input, disposition: "INSTALL_REPLAYED" });
    }
    return status({ ...input, disposition: "INSTALLED" });
  };

  return Object.freeze({ request, advance, install, status, getForOwner });
}

export type CreatorScriptBuildRuntime = ReturnType<
  typeof createCreatorScriptBuildRuntime
>;
