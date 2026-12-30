import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createBuildEditorialReview,applyBuildEditorialReview} from '../../lib/creator/creatorScriptBuildEditorialReview.ts';
import {prepareHistoricalThemePlan,buildHistoricalThemeAdmission,HISTORICAL_THEME_POLICY_VERSION} from '../../lib/creator/creatorHistoricalThemeAdmission.ts';
import { createSnapshot, authorityFixture } from '../test-support/creator-script-repair-replay.mjs';
import {createCreatorScriptBuildSnapshot,createCreatorScriptBuildIdempotencyKey} from '../../lib/creator/creatorScriptBuild.ts';
import {createCreatorScriptBuildScriptGenerationInput,createCreatorScriptBuildScriptGenerationSemanticFingerprint} from '../../lib/creator/creatorScriptBuildScriptGenerationCoordinator.ts';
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

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function previewDecision(preview,storyStructure=null){return {reviewId:preview.reviewId,confirmed:true,excludedClaimIds:[],supportReview:preview.claims.flatMap(c=>c.support.map(e=>({claimId:c.claimId,evidenceId:e.evidenceId,verdict:'supports'}))),rationale:'Synthetic fixture review for safe testing.',storyStructure};}
function inspect(snap,auth,storyStructure=null){
 const view=createBuildEditorialReview({buildId,snapshot:snap,authority:auth});
 const d=previewDecision(view,storyStructure);
 let generated;
 try{const v=createCreatorScriptBuildScriptGenerationInput({buildId,snapshot:snap,authority:auth,editorialReviewDecision:d});generated={input:hash(v),fingerprint:createCreatorScriptBuildScriptGenerationSemanticFingerprint(v)};}
 catch(e){generated={error:e.message,diagnostics:e.diagnostics};}
 return {view:hash(view),reviewId:view.reviewId,generated};
}
const scientific=createCreatorScriptBuildSnapshot({...snapshot,requestedDurationSeconds:480,strategy:{...snapshot.strategy,format:'youtube_video',narrativePolicy:'science_documentary_v1'}});
let fiction;
try{
 const fictClaim={claimId:'fiction-1',claimType:'THOUGHT_EXPERIMENT',text:'Imagine a future alternative scenario as a thought experiment.',propositionKind:'world_state',origin:{attributedEntity:null,referencedWork:null}};
 const g=createResearchClaimEvidenceGraph({...graph,claims:[...graph.claims,fictClaim]});
 const sc=g.sources.map(s=>assessResearchSource(s,classifyResearchSourceDirectness(s).directness));const a=resolveClaimAuthority({graph:g,sourceAssessments:sc});
 const auth={...authority,graph:g,sourceAssessments:sc,initialAuthority:a,finalAuthority:a,permittedClaimIds:g.claims.map(c=>c.claimId)};
 const view=createBuildEditorialReview({buildId,snapshot,authority:auth});
 assert.equal(view.fictionAvailable,true);
 fiction=inspect(snapshot,auth,'geopolitical_fiction_2055_2075_v1');
}catch(e){fiction={error:e.message};}
assert.deepEqual({standard:inspect(snapshot,authority),science:inspect(scientific,authority),fiction},{"standard":{"view":"00fda4eb35c7b0ed8df953c47145afbc700fdc072b90e1b3a69ed51c948256bf","reviewId":"67060728ee1a8c5c5e8713a7a9411891edd5820b945281476cfbaf1d452f9956","generated":{"input":"eebb108f5aad0e639f65697f0107cff456147bbae8fa55a3b3875359be04ce23","fingerprint":"creator-script-build-script-generation-semantic-v1:e3831751ea53144010bc84698af1ec86586f592bf676da8daafa759fbd7d3a32"}},"science":{"view":"792ea0f0f8ad2d9074a5eb1662bcd63d713a5f21d7d25592158d34d7770c8d52","reviewId":"5f3a8ef19f6b147d12afffd4556249675b17a662e8c295fd6638d71d5c44a337","generated":{"error":"CREATOR_SCRIPT_BUILD_LONG_FORM_EVIDENCE_NOT_READY","diagnostics":{"sectionNative":true,"readinessApplicable":true,"reasonCodes":"missing_scientific_tension_capability,insufficient_factual_foundation","reasonCount":2,"fallbackBodySectionCount":2,"collapsedBodySectionCount":0}}},"fiction":{"view":"39d00ccd8d4e97475e32be6fe647cbd3307bc22b6d82c2b7d93a9a91c9146299","reviewId":"66a9ad37a600558c00f0f9b990619f517874a2b08176910c6a1766289d815a5e","generated":{"input":"0aec9cb34febc42fa0a658ba3b568efee773f8a2b845295c75c6659f8b990543","fingerprint":"creator-script-build-script-generation-semantic-v1:52cf9752a802b8061eb1d887edbed5c79ca98c64b1394ab9f06766c141a31f26"}}});
console.log("LEGACY_STANDARD_SCIENCE_FICTION_EXACT_PARITY_PASS");
