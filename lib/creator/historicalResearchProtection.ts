import { isDeepStrictEqual } from "node:util";
import { creatorScriptHasGroundingBlocker } from "./creatorScript.ts";
import { attachCreatorProjectState, inspectCreatorProjectStatePersistenceAuthority, isValidCreatorProjectState, readCreatorProjectState } from "./projectState.ts";
import type { CreatorUsedMediaGovernanceResult } from "./usedMediaGovernance.ts";

/** Historical approval remains history, not authority for a new export. */
export function withCurrentCreatorResearchGovernance(
  project: Record<string, unknown>,
  result: CreatorUsedMediaGovernanceResult,
): CreatorUsedMediaGovernanceResult {
  let requiresReview = false;
  try {
    const authority = inspectCreatorProjectStatePersistenceAuthority(project);
    requiresReview = authority.status.startsWith("malformed_") ||
      Boolean(authority.script && creatorScriptHasGroundingBlocker(authority.script));
  } catch { requiresReview = true; }
  if (!requiresReview || result.governance.issues.some(issue => issue.code === "RESEARCH_REVALIDATION_REQUIRED" && issue.subjectId === "creator_script")) return result;
  return {
    ...result, governance: {
      ...result.governance, status: "blocked", requiresManualReview: true,
      blockedIssueCount: result.governance.blockedIssueCount + 1,
      issues: [...result.governance.issues, {
        code: "RESEARCH_REVALIDATION_REQUIRED", severity: "blocked", subjectId: "creator_script",
        message: "Validate current evidence before a new export or publication. Historical content and media remain preserved.",
      }],
    },
  };
}

/** The only writable projection during a preservation-only autosave is navigation.
 * The caller must enforce owner/CAS and must not write legacy shadow columns. */
export function createHistoricalResearchPreservationEnvelope(
  project: Record<string, unknown>, body: Record<string, unknown>,
): { ok: true; envelope: unknown } | { ok: false } {
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
  const authority = inspectCreatorProjectStatePersistenceAuthority(project);
  if (authority.status !== "valid" || !authority.script || has("creatorScriptMutation")) return { ok: false };
  const saved = readCreatorProjectState(project);
  let candidate = saved;
  if (has("creatorProjectState")) {
    if (!isValidCreatorProjectState(body.creatorProjectState)) return { ok: false };
    candidate = body.creatorProjectState;
    const oldState = { ...saved, navigation: undefined };
    const newState = { ...candidate, navigation: undefined };
    // Compare the exact JSON transport projections: hydrated optional fields
    // may be undefined in memory and absent in the HTTP request.
    // Do not normalize the candidate (which could conceal a real mutation).
    if (!isDeepStrictEqual(JSON.parse(JSON.stringify(oldState)), JSON.parse(JSON.stringify(newState)))) return { ok: false };
  }
  const projections: Record<string, unknown> = {
    scenes: project.scenes, refinedCreatorScenes: project.refined_creator_scenes,
    creatorProductionPackage: project.creator_production_package,
    creatorMentorResult: project.creator_mentor_result,
    youtubeMetadataResult: project.youtube_metadata,
    youtubeThumbnailResult: project.youtube_thumbnail,
    exportedMovieUrl: project.exported_movie_url, exportSignature: project.export_signature,
    sceneOptimizationResult: project.scene_optimization_result,
    sceneOptimizationSummary: project.scene_optimization_summary,
  };
  const empty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);
  if (Object.entries(projections).some(([key, value]) =>
    has(key) && !(empty(body[key]) && empty(value)) && !isDeepStrictEqual(body[key], value))) return { ok: false };
  // Ignore client-supplied envelopes: the retained canonical contract never installs them on historical autosave.
  // Preserve the exact stored snapshot, not the normalized read projection.
  if (!has("creatorProjectState") || !candidate.navigation || isDeepStrictEqual(candidate.navigation, saved.navigation)) {
    return { ok: true, envelope: project.exported_movie_result };
  }
  return { ok: true, envelope: attachCreatorProjectState(project.exported_movie_result, {
    ...authority.snapshot, navigation: candidate.navigation,
  }) };
}
