import {prepareHistoricalThemePlan,buildHistoricalThemeAdmission,HISTORICAL_THEME_POLICY_VERSION} from "./creatorHistoricalThemeAdmission.ts";
import {getCreatorScriptDurationContract,shouldUseCreatorScriptSectionNativeGeneration} from "./creatorScript.ts";
import type {CreatorLongFormEvidenceReadinessReason} from "../research/creatorLongFormEvidenceReadiness.ts";
import {prepareCreatorEditorialReviewContext} from "./creatorScriptEditorialReviewContext.ts";
import { createHash } from "node:crypto";
import { canonicalCreatorScriptBuildJson, type CreatorScriptBuildJson, type CreatorScriptBuildRecord, type CreatorScriptBuildSnapshot } from "./creatorScriptBuild.ts";
import { normalizeCreatorScriptBuildAuthorityResultFromCheckpoint, type CreatorScriptBuildAuthorityStageResult } from "./creatorScriptBuildAuthorityCoordinator.ts";
import { normalizeCreatorScriptBuildResearchResultFromCheckpoint } from "./creatorScriptBuildResearchEditorialCoordinator.ts";
import { resolveClaimAuthority } from "../research/claimAuthorityResolver.ts";
import { createResearchClaimEvidenceGraph, researchClaimRequiresEvidence } from "../research/claimEvidenceGraph.ts";
import { applyCounterEvidenceScopeReview, createScriptPlannerGenerationGroundingGate, type ScriptPlannerEditorialContext } from "../research/scriptPlannerEditorialContext.ts";
export type CreatorSupportReview = {
    claimId: string;
    evidenceId: string;
    verdict: "supports" | "unsupported" | "disputed";
};
export type CreatorEditorialReviewDecision = {
    reviewId: string;
    confirmed: true;
    excludedClaimIds: string[];
    supportReview: CreatorSupportReview[];
    rationale: string;
    storyStructure: null | "geopolitical_fiction_2055_2075_v1";
};
const clean = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, max) : "";
function sortedUniqueIds(values: readonly string[], code: string) {
    const normalized = values.map((value) => clean(value, 300));
    if (normalized.some((value) => !value) ||
        new Set(normalized).size !== normalized.length) {
        throw new Error(code);
    }
    return normalized.toSorted((left, right) => left.localeCompare(right));
}
export function createPermittedGraph(authority: CreatorScriptBuildAuthorityStageResult) {
    const permittedClaimIds = sortedUniqueIds(authority.permittedClaimIds, "CREATOR_SCRIPT_BUILD_PERMITTED_CLAIMS_INVALID");
    const excluded = new Set([
        ...authority.excludedPrimaryClaimIds,
        ...authority.unresolvedClaimIds,
    ]);
    if (permittedClaimIds.some((claimId) => excluded.has(claimId))) {
        throw new Error("CREATOR_SCRIPT_BUILD_PERMITTED_CLAIM_EXCLUDED");
    }
    const permittedSet = new Set(permittedClaimIds);
    const graphClaimIds = new Set(authority.graph.claims.map((claim) => claim.claimId));
    const missing = permittedClaimIds.find((claimId) => !graphClaimIds.has(claimId));
    if (missing) {
        throw new Error(`CREATOR_SCRIPT_BUILD_PERMITTED_CLAIM_MISSING:${missing}`);
    }
    const claims = authority.graph.claims
        .filter((claim) => permittedSet.has(claim.claimId))
        .toSorted((left, right) => left.claimId.localeCompare(right.claimId));
    if (claims.length === 0) {
        throw new Error("CREATOR_SCRIPT_BUILD_PERMITTED_CLAIMS_REQUIRED");
    }
    const links = authority.graph.links
        .filter((link) => permittedSet.has(link.claimId))
        .toSorted((left, right) => {
        const claimOrder = left.claimId.localeCompare(right.claimId);
        if (claimOrder !== 0)
            return claimOrder;
        const evidenceOrder = left.evidenceId.localeCompare(right.evidenceId);
        return evidenceOrder !== 0
            ? evidenceOrder
            : left.stance.localeCompare(right.stance);
    });
    const evidenceIds = new Set(links.map((link) => link.evidenceId));
    const evidence = authority.graph.evidence
        .filter((item) => evidenceIds.has(item.evidenceId))
        .toSorted((left, right) => left.evidenceId.localeCompare(right.evidenceId));
    const sourceIds = new Set(evidence.map((item) => item.sourceId));
    const sources = authority.graph.sources
        .filter((source) => sourceIds.has(source.sourceId))
        .toSorted((left, right) => left.sourceId.localeCompare(right.sourceId));
    const assessmentBySourceId = new Map(authority.sourceAssessments.map((item) => [item.sourceId, item]));
    const sourceAssessments = sources.map((source) => {
        const assessment = assessmentBySourceId.get(source.sourceId);
        if (!assessment) {
            throw new Error(`CREATOR_SCRIPT_BUILD_SOURCE_ASSESSMENT_MISSING:${source.sourceId}`);
        }
        return assessment;
    });
    return {
        graph: createResearchClaimEvidenceGraph({ sources, claims, evidence, links }),
        sourceAssessments,
        permittedClaimIds,
    };
}
type BuildEditorialReviewInput = {
    buildId: string;
    snapshot: CreatorScriptBuildSnapshot;
    authority: CreatorScriptBuildAuthorityStageResult;
};

export const CREATOR_BUILD_EDITORIAL_REVIEW_VERSION = "creator-editorial-review-v2";

function prepareBuildEditorialReview(input: BuildEditorialReviewInput) {
    const prepared = prepareCreatorEditorialReviewContext({
        creatorProfile: input.snapshot.creatorProfile,
        language: input.snapshot.language,
        requestedDurationSeconds: input.snapshot.requestedDurationSeconds,
        narrativePolicy: input.snapshot.strategy.narrativePolicy,
        graph: input.authority.graph,
        sourceAssessments: input.authority.sourceAssessments,
    });
    const sectionNative=shouldUseCreatorScriptSectionNativeGeneration(getCreatorScriptDurationContract({targetDurationSec:input.snapshot.requestedDurationSeconds,language:input.snapshot.language,actualWordCount:0}).targetWordCount);
    const themed=prepareHistoricalThemePlan({snapshot:input.snapshot,standardPlan:prepared.standardPlan,sectionNative});
    if(!themed.active)return prepared;
    if(!prepared.standardReadiness.eligible)return {...prepared,standardPlan:[...themed.plan]};
    const scoped=buildHistoricalThemeAdmission({context:prepared.context,plan:themed.plan,permittedClaimIds:input.authority.permittedClaimIds,sectionNative});
    const reasons:CreatorLongFormEvidenceReadinessReason[]=scoped.reasons.map(r=>
        r.includes("DEMONSTRATION_CAPABILITY")?"missing_grounded_demonstration_capability":
        r.includes("UNCERTAINTY_CAPABILITY")?"missing_uncertainty_capability":
        r.includes("COUNTERVIEW_CAPABILITY")?"missing_counterview_capability":"insufficient_factual_foundation");
    return {...prepared,standardPlan:[...themed.plan],
        standardReadiness:{...prepared.standardReadiness,eligible:scoped.eligible,reasonCodes:[...new Set(reasons)]}};
}

function buildEditorialReviewFingerprint(
    input: BuildEditorialReviewInput,
    prepared: ReturnType<typeof prepareBuildEditorialReview>,
    version: string,
) {
    return createHash("sha256").update(canonicalCreatorScriptBuildJson({
        version,
        buildId: input.buildId,
        snapshot: input.snapshot,
        graph: input.authority.graph,
        assessments: input.authority.sourceAssessments,
        standardPlan: prepared.standardPlan,
        fictionPlan: prepared.fictionPlan,
    })).digest("hex");
}

export function createBuildEditorialReview(input: BuildEditorialReviewInput) {
    const prepared = prepareBuildEditorialReview(input);
    const reviewId = buildEditorialReviewFingerprint(input, prepared, CREATOR_BUILD_EDITORIAL_REVIEW_VERSION);
    const claimsById = new Map(input.authority.graph.claims.map(claim => [claim.claimId, claim]));
    const resolved = resolveClaimAuthority({graph: input.authority.graph, sourceAssessments: [...input.authority.sourceAssessments]});
    const byClaimId = new Map(resolved.claims.map(claim => [claim.claimId, claim]));
    const claims = prepared.claims.map(claim => ({
        ...claim,
        ...((claimsById.get(claim.claimId)?.materialSupport) ? {
            materialSupport: claimsById.get(claim.claimId)!.materialSupport!,
        } : {}),
        requiresEvidence: researchClaimRequiresEvidence(claimsById.get(claim.claimId)!),
        requiresPrimary: byClaimId.get(claim.claimId)!.requiresPrimary,
        primarySupportEvidenceIds: byClaimId.get(claim.claimId)!.qualifyingPrimaryEvidenceIds,
    }));
    return {...prepared, claims, reviewId};
}

export type CreatorBuildEditorialReview = ReturnType<typeof createBuildEditorialReview> & {
    completeness?: {
        researchBrief: string;
        comparisonQuestions: readonly string[];
        unrepresentedPassages: Array<{ sourceUrl: string; sourceTitle: string; excerpt: string; start: number; end: number }>;
    };
};

export function reviewForBuild(build: CreatorScriptBuildRecord): CreatorBuildEditorialReview {
    const checkpoint = build.checkpoints.authority;
    if (checkpoint?.status !== "COMPLETED")
        throw Error("CREATOR_EDITORIAL_REVIEW_AUTHORITY_REQUIRED");
    const authority = normalizeCreatorScriptBuildAuthorityResultFromCheckpoint(checkpoint.outputReference);
    const review = createBuildEditorialReview({ buildId: build.buildId, snapshot: build.snapshot, authority });
    const researchCheckpoint = build.checkpoints.research;
    const intent = build.snapshot.strategy.researchIntent;
    if (!intent?.requiredSourceUrls.length || researchCheckpoint?.status !== "COMPLETED") return review;
    const research = normalizeCreatorScriptBuildResearchResultFromCheckpoint(researchCheckpoint.outputReference);
    if (!research.requiredOriginalSources?.length) return review;
    const permitted = new Set(authority.permittedClaimIds);
    const represented = new Set(authority.graph.links
        .filter(link => link.stance === "supports" && permitted.has(link.claimId))
        .map(link => link.evidenceId));
    const supported = new Set(authority.graph.evidence.filter(evidence => represented.has(evidence.evidenceId))
        .map(evidence => JSON.stringify([evidence.sourceId, evidence.excerpt])));
    const sources = new Map(research.sources.map(source => [source.sourceId, source]));
    const unrepresentedPassages = research.requiredOriginalSources.flatMap(receipt => {
        const source = sources.get(receipt.sourceId)!;
        return receipt.blocks.flatMap(block => {
            const excerpt = source.summary!.slice(block.start, block.end);
            if (supported.has(JSON.stringify([source.sourceId, excerpt]))) return [];
            return [{ sourceUrl: receipt.url, sourceTitle: source.title, excerpt, start: block.rawStart, end: block.rawEnd }];
        });
    });
    return {
        ...review,
        completeness: { researchBrief: intent.researchBrief, comparisonQuestions: intent.comparisonQuestions, unrepresentedPassages },
    };
}

function jsonRecord(value: CreatorScriptBuildJson | undefined) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

/** Recognize the retired receipt only to route recovery. It cannot approve any operation. */
export function hasLegacyBuildEditorialReview(build: CreatorScriptBuildRecord) {
    if (!["SCRIPT_GENERATED", "REPAIRING", "ACCEPTED"].includes(build.state)) return false;
    const generation = build.checkpoints.script_generation;
    const authority = build.checkpoints.authority;
    const output = jsonRecord(generation?.outputReference);
    const result = jsonRecord(output?.result);
    const decision = jsonRecord(result?.editorialReviewDecision);
    if (authority?.status !== "COMPLETED" || generation?.status !== "COMPLETED" ||
        output?.version !== "0.19E3A-script-generation-checkpoint-output-v1" ||
        result?.version !== "0.19E3A-script-generation-result-v1" ||
        !decision || Object.keys(decision).sort().join(",") !== "confirmed,excludedClaimIds,rationale,reviewId,storyStructure" ||
        decision.confirmed !== true || typeof decision.reviewId !== "string") return false;

    const input = {
        buildId: build.buildId,
        snapshot: build.snapshot,
        authority: normalizeCreatorScriptBuildAuthorityResultFromCheckpoint(authority.outputReference),
    };
    return decision.reviewId === buildEditorialReviewFingerprint(input, prepareBuildEditorialReview(input), "creator-editorial-review-v1");
}

function projectReviewedSupport(
    view: CreatorBuildEditorialReview,
    graph: CreatorScriptBuildAuthorityStageResult["graph"],
    decision: CreatorEditorialReviewDecision,
) {
    const pair = (claimId: string, evidenceId: string) => JSON.stringify([claimId, evidenceId]);
    const allowed = new Set(view.claims.flatMap(claim =>
        claim.support.map(evidence => pair(claim.claimId, evidence.evidenceId)),
    ));
    if (!Array.isArray(decision.supportReview) || decision.supportReview.length !== allowed.size)
        throw Error("CREATOR_EDITORIAL_SUPPORT_REVIEW_REQUIRED");

    const verified = new Set<string>();
    const excluded = new Set(decision.excludedClaimIds);
    for (const item of decision.supportReview) {
        if (!item || typeof item !== "object" || Object.keys(item).sort().join(",") !== "claimId,evidenceId,verdict" ||
            typeof item.claimId !== "string" || typeof item.evidenceId !== "string" ||
            !["supports", "unsupported", "disputed"].includes(item.verdict) ||
            !allowed.delete(pair(item.claimId, item.evidenceId))) {
            throw Error("CREATOR_EDITORIAL_SUPPORT_REVIEW_INVALID");
        }
        if (item.verdict === "disputed" && !excluded.has(item.claimId))
            throw Error("CREATOR_EDITORIAL_SUPPORT_DISPUTED");
        if (item.verdict === "supports") verified.add(pair(item.claimId, item.evidenceId));
    }

    for (const claim of graph.claims) {
        if (excluded.has(claim.claimId)) continue;
        if (claim.materialSupport?.some(component =>
            component.evidenceIds.some(evidenceId => !verified.has(pair(claim.claimId, evidenceId))),
        )) throw Error("CREATOR_EDITORIAL_MATERIAL_SUPPORT_REQUIRED");
    }

    const links = graph.links.filter(link =>
        link.stance !== "supports" || verified.has(pair(link.claimId, link.evidenceId)),
    );
    const evidenceIds = new Set(links.map(link => link.evidenceId));
    return createResearchClaimEvidenceGraph({
        ...graph, links, evidence: graph.evidence.filter(evidence => evidenceIds.has(evidence.evidenceId)),
    });
}

export function applyBuildEditorialReview(input: {
    buildId: string;
    snapshot: CreatorScriptBuildSnapshot;
    authority: CreatorScriptBuildAuthorityStageResult;
    decision: unknown;
}): {
    context: ScriptPlannerEditorialContext;
    decision: CreatorEditorialReviewDecision;
    sectionPlan: CreatorBuildEditorialReview["standardPlan"];
} {
    const view = createBuildEditorialReview(input);
    const d = input.decision as CreatorEditorialReviewDecision | null;
    if (!d || typeof d !== "object" || Array.isArray(d) || Object.keys(d).sort().join(",") !== "confirmed,excludedClaimIds,rationale,reviewId,storyStructure,supportReview" || d.confirmed !== true || d.reviewId !== view.reviewId || !Array.isArray(d.excludedClaimIds) || d.excludedClaimIds.some(id => typeof id !== "string") || new Set(d.excludedClaimIds).size !== d.excludedClaimIds.length || typeof d.rationale !== "string" || d.rationale.trim().length < 12 || d.rationale.length > 1000 || ![null, "geopolitical_fiction_2055_2075_v1"].includes(d.storyStructure))
        throw Error("CREATOR_EDITORIAL_REVIEW_INVALID_OR_STALE");
    if (d.storyStructure && !view.fictionAvailable)
        throw Error("CREATOR_EDITORIAL_REVIEW_FICTION_SCOPE_INVALID");
    const graph = projectReviewedSupport(view, input.authority.graph, d);
    const reviewed = prepareCreatorEditorialReviewContext({
        creatorProfile: input.snapshot.creatorProfile,
        language: input.snapshot.language,
        requestedDurationSeconds: input.snapshot.requestedDurationSeconds,
        narrativePolicy: input.snapshot.strategy.narrativePolicy,
        graph,
        sourceAssessments: input.authority.sourceAssessments,
    });
    let context = reviewed.context;
    try {
        if (d.excludedClaimIds.length || reviewed.counterReview.unresolvedClaimIds.length)
            context = applyCounterEvidenceScopeReview(reviewed.context, { snapshotFingerprint: reviewed.counterReview.snapshotFingerprint, excludedClaimIds: d.excludedClaimIds, rationale: d.rationale, confirmed: true }, graph);
    }
    catch {
        throw Error("CREATOR_EDITORIAL_REVIEW_UNRESOLVED");
    }
    if (!createScriptPlannerGenerationGroundingGate(context).eligible)
        throw Error("CREATOR_EDITORIAL_REVIEW_EVIDENCE_BLOCKED");
    const sectionPlan=d.storyStructure?view.fictionPlan:view.standardPlan;
    if(!sectionPlan)throw Error("CREATOR_EDITORIAL_REVIEW_PLAN_REQUIRED");
    if(input.snapshot.contractVersions.creatorHistoricalThemePolicy===HISTORICAL_THEME_POLICY_VERSION&&!d.storyStructure&&sectionPlan.some(s=>s.ownershipBoundary.owns.some(t=>t.startsWith("approved_theme:")))){
        const scoped=buildHistoricalThemeAdmission({context,plan:sectionPlan,permittedClaimIds:input.authority.permittedClaimIds,sectionNative:true});
        if(!scoped.eligible||!view.standardReadiness.eligible)throw Error("HISTORICAL_THEME_REVIEW_EVIDENCE_BLOCKED");
    }
    return { context, decision: structuredClone(d), sectionPlan:structuredClone(sectionPlan) };
}
