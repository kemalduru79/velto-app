import assert from 'node:assert/strict';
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
const orig=authorityFixture(),src=orig.graph.sources[0];
const texts=[
 'Community status signals social recognition within the synthetic example.',
 'Money provides a medium for exchange in the synthetic example.',
 'In a synthetic identity study, 120 randomly assigned participants completed six measured observations and reported a 25 percent increase in recall.',
 'Meaning may involve purpose and relationships in the synthetic example.',
 'In one documented synthetic trial, 120 volunteers completed six observations.',
 'This synthetic observation is limited to one sampling frame and cannot establish identical effects in all populations.'
];
const graph=createResearchClaimEvidenceGraph({sources:[src],claims:texts.map((text,i)=>({claimId:'claim-'+i,claimType:'FACT',text,propositionKind:'world_state',origin:{attributedEntity:null,referencedWork:null}})),evidence:texts.map((excerpt,i)=>({evidenceId:'e-'+i,sourceId:src.sourceId,excerpt,contextNote:null,locator:{section:'overview',page:null,timecodeStartSec:null,timecodeEndSec:null}})),links:texts.map((_,i)=>({claimId:'claim-'+i,evidenceId:'e-'+i,stance:'supports'}))});
const sourceAssessments=graph.sources.map(s=>assessResearchSource(s,classifyResearchSourceDirectness(s).directness));
const resolved=resolveClaimAuthority({graph,sourceAssessments});
const authority={...orig,graph,sourceAssessments,initialAuthority:resolved,finalAuthority:resolved,excludedPrimaryClaimIds:[],unresolvedClaimIds:[],permittedClaimIds:graph.claims.map(c=>c.claimId)};

const baseline=createCreatorScriptBuildScriptGenerationInput({snapshot,authority});
assert.equal(baseline.sectionNative,true);
const legacy=prepareHistoricalThemePlan({snapshot,standardPlan:baseline.sectionPlan,sectionNative:true});
assert.equal(legacy.active,false);assert.equal(legacy.plan,baseline.sectionPlan);
const versioned=createCreatorScriptBuildSnapshot({...snapshot,contractVersions:{...snapshot.contractVersions,creatorHistoricalThemePolicy:HISTORICAL_THEME_POLICY_VERSION}});
assert.notEqual(createCreatorScriptBuildIdempotencyKey({ownerId:'owner',snapshot}),createCreatorScriptBuildIdempotencyKey({ownerId:'owner',snapshot:versioned}));
const scoped=prepareHistoricalThemePlan({snapshot:versioned,standardPlan:baseline.sectionPlan,sectionNative:true});
assert.equal(scoped.active,true);
const body=scoped.plan.filter(s=>s.kind==='body');
assert.deepEqual(body.map(s=>s.ownershipBoundary.owns.find(x=>x.startsWith('approved_theme:'))),['approved_theme:status','approved_theme:money','approved_theme:identity','approved_theme:meaning']);
for(let i=0;i<scoped.plan.length;i++){const a=scoped.plan[i],b=baseline.sectionPlan[i];for(const k of ['id','kind','minimumWords','targetWords','maximumWords'])assert.equal(a[k],b[k])}
assert.equal(prepareHistoricalThemePlan({snapshot:versioned,standardPlan:baseline.sectionPlan,sectionNative:true,storyStructure:'geopolitical_fiction_2055_2075_v1'}).plan,baseline.sectionPlan);
assert.equal(prepareHistoricalThemePlan({snapshot:versioned,standardPlan:baseline.sectionPlan,sectionNative:false}).plan,baseline.sectionPlan);
assert.equal(prepareHistoricalThemePlan({snapshot:{...versioned,strategy:{...versioned.strategy,narrativePolicy:'science_documentary_v1'}},standardPlan:baseline.sectionPlan,sectionNative:true}).plan,baseline.sectionPlan);
assert.throws(()=>prepareHistoricalThemePlan({snapshot:{...versioned,contractVersions:{...versioned.contractVersions,creatorHistoricalThemePolicy:'unknown'}},standardPlan:baseline.sectionPlan,sectionNative:true}),/VERSION_INVALID/);
const collision=createCreatorScriptBuildSnapshot({...versioned,strategy:{...versioned.strategy,approvedStrategy:{themes:['Status','STATUS','Identity','Meaning']}}});
assert.throws(()=>prepareHistoricalThemePlan({snapshot:collision,standardPlan:baseline.sectionPlan,sectionNative:true}),/PLAN_AMBIGUOUS/);
const admitted=buildHistoricalThemeAdmission({context:baseline.editorialContext,plan:scoped.plan,permittedClaimIds:baseline.permittedClaimIds,sectionNative:true});
console.log('THEME_PACK_RESULT',JSON.stringify({eligible:admitted.eligible,reasons:admitted.reasons,routes:admitted.sectionClaimRouting}));
assert.equal(admitted.eligible,true);
assert.deepEqual(body.map(s=>admitted.sectionClaimRouting.find(r=>r.sectionId===s.id).claimIds),[['claim-0'],['claim-1'],['claim-2'],['claim-3']]);
assert.deepEqual(admitted.sectionClaimRouting.at(-1).claimIds,[]);
assert.equal(admitted.sectionClaimRouting.every(r=>!r.usedFallback),true);
const negative=buildHistoricalThemeAdmission({context:baseline.editorialContext,plan:scoped.plan,permittedClaimIds:baseline.permittedClaimIds.filter(id=>id!=='claim-1'),sectionNative:true});
assert.equal(negative.eligible,false);assert.deepEqual(negative.sectionClaimRouting.find(r=>r.sectionId===body[1].id).claimIds,[]);
assert.ok(negative.reasons.some(x=>x.includes('EVIDENCE_DEPENDENT_SECTION_EMPTY')));
const replay=prepareHistoricalThemePlan({snapshot:versioned,standardPlan:baseline.sectionPlan,sectionNative:true});
assert.deepEqual(replay,scoped);
assert.deepEqual(buildHistoricalThemeAdmission({context:baseline.editorialContext,plan:replay.plan,permittedClaimIds:baseline.permittedClaimIds,sectionNative:true}),admitted);
console.log('HISTORICAL_THEME_PLAN_AND_BOUNDED_AUTHORITY_REPLAY_PASS');
