import assert from "node:assert/strict";
import {buildCreatorProjectState} from "../../lib/creator/projectState.ts";
import {createCreatorScriptBuildSnapshotFromProject,CREATOR_SCRIPT_BUILD_CONTRACT_VERSIONS} from "../../lib/creator/creatorScriptBuildSnapshot.server.ts";
import {HISTORICAL_THEME_POLICY_VERSION} from "../../lib/creator/creatorHistoricalThemeAdmission.ts";
import {createBuildEditorialReview} from "../../lib/creator/creatorScriptBuildEditorialReview.ts";
import {authority,buildId} from "./step212-preview.mjs";
const ownerId = "00000000-0000-4000-8000-000000000001";
const otherOwnerId = "00000000-0000-4000-8000-000000000099";
const projectId = "10000000-0000-4000-8000-000000000001";
const revision = "2026-10-03T14:00:00.000Z";

const clone = (value) => structuredClone(value);

function canonicalState() {
  return buildCreatorProjectState({
    navigation: { workspaceStep: 2, productionSubstep: "setup" },
    brief: {
      topic: "Memory and identity",
      language: "en",
      country: "global",
      ageGroup: "professional_18",
      contentType: "educational_explainer",
      format: "youtube_video",
      durationPreset: "custom",
      durationSec: 660,
      customDurationSec: 660,
      qualityMode: "standard",
      targetPlatforms: ["youtube"],
    },
    strategy: {
      mentorResult: {
        audienceInsight: ["Viewers want evidence."],
        hookPatterns: ["What if memory changes?"],
        videoIdeas: [
          { title: "The Memory That Made You", concept: "Recommended duplicate" },
          { title: "Identity After Recall", concept: "Alternative framing" },
        ],
        recommendedIdea: {
          title: "The Memory That Made You",
          reason: "Follow reconstructive memory into identity.",
        },
        productionPlan: ["Ground claims."],
        strategySelection: {
          directionId: "alternative-1",
          hook: "What if your defining memory changed each time?",
        },
      },
      selectedDirectionId: "alternative-1",
      selectedHook: "What if your defining memory changed each time?",
      strategyFingerprint: "creator-strategy-v1-authoritative",
      profileSnapshot: {
        brandName: "",
        brandVoice: "premium documentary",
        defaultAudience: "educated general audience",
        defaultVisualStyle: "cinematic",
        defaultCountry: "global",
        defaultFormat: "youtube_video",
        defaultQualityMode: "standard",
        defaultCreditPreference: "balanced",
        editorialConstitution: {
          mission: "Explain carefully.",
          audiencePromise: "Grounded narration.",
          editorialPointOfView: "Evidence first.",
        },
      },
      script: null,
      pendingRefinement: null,
      revisionHistory: [],
    },
    production: {
      package: null,
      refinedScenes: [],
      backgroundMusic: null,
      projectContinuityMode: "independent",
      sceneContinuityModes: {},
      voicePreferences: null,
    },
    createReview: { scenes: [] },
    publish: {
      metadata: null,
      thumbnail: null,
      thumbnailDesign: null,
      confirmations: {},
      packageDownloaded: false,
      packageSignature: "",
      finalVideoUrl: "",
      finalVideoSignature: "",
    },
  });
}

function project(overrides = {}) {
  return {
    id: projectId,
    owner_user_id: ownerId,
    flow_type: "creator_lab",
    updated_at: revision,
    exported_movie_result: { creatorProjectState: canonicalState() },
    ...overrides,
  };
}

class ProjectRepository {
  constructor(value = project()) {
    this.project = clone(value);
    this.reads = 0;
  }

  async getForOwner(requestedProjectId, requestedOwnerId) {
    this.reads += 1;
    return requestedProjectId === this.project.id && requestedOwnerId === ownerId
      ? clone(this.project)
      : null;
  }
}


async function make({themes=false,duration=600,science=false}={}) {
 const p=project();const state=p.exported_movie_result.creatorProjectState;
 state.brief.durationSec=duration;state.brief.customDurationSec=duration;
 if(science)state.brief.narrativePolicy="science_documentary_v1";
 if(themes)state.strategy.mentorResult.productionPlan=["Structure the script into four thematic sections: Status, Money, Identity, Meaning, with smooth transitions."];
 const result=await createCreatorScriptBuildSnapshotFromProject({ownerId,projectId,expectedProjectUpdatedAt:revision,projectRepository:new ProjectRepository(p)});
 return result.snapshot;
}
const former=await make();
assert.deepEqual(former.contractVersions,CREATOR_SCRIPT_BUILD_CONTRACT_VERSIONS);
const fresh=await make({themes:true});
assert.equal(fresh.contractVersions.creatorHistoricalThemePolicy,HISTORICAL_THEME_POLICY_VERSION);
assert.deepEqual(await make({themes:true}),fresh);
assert.deepEqual((await make({themes:true,duration:180})).contractVersions,CREATOR_SCRIPT_BUILD_CONTRACT_VERSIONS);
assert.deepEqual((await make({themes:true,duration:480,science:true})).contractVersions,CREATOR_SCRIPT_BUILD_CONTRACT_VERSIONS);
const view=createBuildEditorialReview({buildId,snapshot:fresh,authority});
assert.equal(view.standardReadiness.eligible,true);
assert.deepEqual(view.standardPlan.filter(s=>s.kind==="body").map(s=>s.ownershipBoundary.owns.find(t=>t.startsWith("approved_theme:"))),["approved_theme:status","approved_theme:money","approved_theme:identity","approved_theme:meaning"]);
assert.equal(former.contractVersions.creatorHistoricalThemePolicy,undefined);
console.log("FRESH_PRODUCTION_SNAPSHOT_MARKER_AND_SCOPED_PREVIEW_PASS");
