import assert from 'node:assert/strict';
import {createBuildEditorialReview,applyBuildEditorialReview} from '../../lib/creator/creatorScriptBuildEditorialReview.ts';
import {prepareHistoricalThemePlan,buildHistoricalThemeAdmission,HISTORICAL_THEME_POLICY_VERSION} from '../../lib/creator/creatorHistoricalThemeAdmission.ts';
import { createSnapshot, authorityFixture } from '../test-support/creator-script-repair-replay.mjs';
import {createCreatorScriptBuildSnapshot,createCreatorScriptBuildIdempotencyKey} from '../../lib/creator/creatorScriptBuild.ts';
import {createCreatorScriptBuildScriptGenerationInput} from '../../lib/creator/creatorScriptBuildScriptGenerationCoordinator.ts';
import {createCreatorScriptSectionClaimRouting,createCreatorLongFormEvidenceReadiness} from '../../lib/research/creatorLongFormEvidenceReadiness.ts';
import {createResearchClaimEvidenceGraph} from '../../lib/research/claimEvidenceGraph.ts';
import {resolveClaimAuthority} from '../../lib/research/claimAuthorityResolver.ts';
import {assessResearchSource,classifyResearchSourceDirectness} from '../../lib/research/sourceAssessment.ts';
import {createCreatorScriptSectionBudgetPlan,createCreatorScriptNarrationControlPlan} from '../../lib/creator/creatorScript.ts';
const strategy = {mentorAnalysis:{productionPlan:["Structure the script into four thematic sections: Status, Money, Identity, Meaning, with smooth transitions."]}};
const base=createSnapshot({requestedDurationSeconds:600});
const snapshot=createCreatorScriptBuildSnapshot({...base,strategy:{...base.strategy,approvedStrategy:strategy}});
const orig=authorityFixture();
const texts=[
 'Community status signals social recognition within the synthetic example.',
 'Money provides a medium for exchange in the synthetic example.',
 'In a synthetic identity study, 120 randomly assigned participants completed six measured observations and reported a 25 percent increase in recall.',
 'Meaning may involve purpose and relationships in the synthetic example.',
 'In one documented synthetic trial, 120 volunteers completed six observations.',
 'This synthetic observation is limited to one sampling frame and cannot establish identical effects in all populations.'
];
const src={...orig.graph.sources[0],summary:texts.join(' ')};
const graph=createResearchClaimEvidenceGraph({sources:[src],claims:texts.map((text,i)=>({claimId:'claim-'+i,claimType:'FACT',text,propositionKind:'world_state',origin:{attributedEntity:null,referencedWork:null}})),evidence:texts.map((excerpt,i)=>({evidenceId:'e-'+i,sourceId:src.sourceId,excerpt,contextNote:null,locator:{section:'overview',page:null,timecodeStartSec:null,timecodeEndSec:null}})),links:texts.map((_,i)=>({claimId:'claim-'+i,evidenceId:'e-'+i,stance:'supports'}))});
const sourceAssessments=graph.sources.map(s=>assessResearchSource(s,classifyResearchSourceDirectness(s).directness));
const resolved=resolveClaimAuthority({graph,sourceAssessments});
const authority={...orig,graph,sourceAssessments,initialAuthority:resolved,finalAuthority:resolved,excludedPrimaryClaimIds:[],unresolvedClaimIds:[],permittedClaimIds:graph.claims.map(c=>c.claimId)};


const buildId='30000000-0000-4000-8000-000000000003';
const preview=createBuildEditorialReview({buildId,snapshot,authority});
console.log('BASE_PREVIEW',preview.reviewId,preview.standardPlan.length,preview.standardReadiness);
const decision={reviewId:preview.reviewId,confirmed:true,excludedClaimIds:[],supportReview:preview.claims.flatMap(c=>c.support.map(e=>({claimId:c.claimId,evidenceId:e.evidenceId,verdict:'supports'}))),rationale:'Synthetic fixture review for safe testing.',storyStructure:null};
const reviewed=applyBuildEditorialReview({buildId,snapshot,authority,decision});
assert.equal(reviewed.sectionPlan.length,6);
console.log('ACTUAL_PREVIEW_APPROVAL_BASELINE_PASS');
const versioned=createCreatorScriptBuildSnapshot({...snapshot,contractVersions:{...snapshot.contractVersions,creatorHistoricalThemePolicy:HISTORICAL_THEME_POLICY_VERSION}});
const themedPreview=createBuildEditorialReview({buildId,snapshot:versioned,authority});
assert.notEqual(themedPreview.reviewId,preview.reviewId);
assert.equal(themedPreview.standardReadiness.eligible,true);
assert.deepEqual(themedPreview.standardPlan.filter(s=>s.kind==='body').map(s=>s.ownershipBoundary.owns.find(t=>t.startsWith('approved_theme:'))),['approved_theme:status','approved_theme:money','approved_theme:identity','approved_theme:meaning']);
const newDecision={...decision,reviewId:themedPreview.reviewId};
assert.throws(()=>applyBuildEditorialReview({buildId,snapshot:versioned,authority,decision}),/STALE/);
assert.throws(()=>createCreatorScriptBuildScriptGenerationInput({snapshot:versioned,authority,buildId}),/EDITORIAL_REVIEW_REQUIRED/);
const admitted=createCreatorScriptBuildScriptGenerationInput({snapshot:versioned,authority,buildId,editorialReviewDecision:newDecision});
assert.deepEqual(admitted.sectionPlan,themedPreview.standardPlan);
assert.deepEqual(admitted.sectionClaimRouting.filter(r=>r.sectionKind==='body').map(r=>r.claimIds),[['claim-0'],['claim-1'],['claim-2'],['claim-3']]);
assert.deepEqual(admitted.sectionEvidenceAuthorities.at(-1).claimIds,[]);
assert.deepEqual(createCreatorScriptBuildScriptGenerationInput({snapshot:versioned,authority,buildId,editorialReviewDecision:newDecision}),admitted);
const blockedAuthority={...authority,permittedClaimIds:authority.permittedClaimIds.filter(id=>id!=='claim-1')};
const blockedPreview=createBuildEditorialReview({buildId,snapshot:versioned,authority:blockedAuthority});
assert.equal(blockedPreview.standardReadiness.eligible,false);
assert.throws(()=>createCreatorScriptBuildScriptGenerationInput({snapshot:versioned,authority:blockedAuthority,buildId,editorialReviewDecision:{...newDecision,reviewId:blockedPreview.reviewId}}),/HISTORICAL_THEME_REVIEW_EVIDENCE_BLOCKED/);
console.log('ACTUAL_THEME_PREVIEW_APPROVAL_GENERATION_AND_REPLAY_PASS');
export {admitted,versioned,authority,buildId,newDecision,preview,decision,snapshot};
