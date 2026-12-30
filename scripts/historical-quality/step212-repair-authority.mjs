import assert from 'node:assert/strict';
import {admitted,versioned,authority,buildId,newDecision} from './step212-preview.mjs';
import {buildRecord,MemoryRepository,ownerId,revision,generationNow,repairNow,textWithWords} from '../test-support/creator-script-repair-replay.mjs';
import {runCreatorScriptBuildScriptGenerationCoordinator,generationInputFromCheckpoint} from '../../lib/creator/creatorScriptBuildScriptGenerationCoordinator.ts';
import {createCreatorScriptBuildScriptRepairInput,createCreatorScriptBuildScriptRepairSemanticFingerprint,runCreatorScriptBuildScriptRepairCoordinator,replayCreatorScriptBuildCompletedRepair} from '../../lib/creator/creatorScriptBuildScriptRepairCoordinator.ts';
import {createCreatorScriptNarrationAuthority} from '../../lib/creator/creatorScript.ts';
import {evaluateCreatorScriptAcceptance} from '../../lib/creator/creatorScriptAcceptance.ts';
import {createFinalSemanticReviewInput} from '../../lib/creator/creatorScriptBuildFinalSemanticReview.ts';
const initial=buildRecord(versioned);
initial.checkpoints.authority.outputReference.result=authority;
const repository=new MemoryRepository(initial);
const target=admitted.sectionPlan[2];
let calls=0;
const gen=await runCreatorScriptBuildScriptGenerationCoordinator({ownerId,buildId,editorialReviewDecision:newDecision,dependencies:{
 repository,getCurrentProjectRevision:async()=>revision,now:()=>generationNow,
 executeScriptGeneration:async input=>{
  calls++;assert.deepEqual(input,admitted);
  return {version:'0.19E3A-script-generation-proposal-v1',sections:input.sectionPlan.map((s,i)=>({
   heading:'Distinct heading '+i,text:textWithWords('section'+i+'word',s.id===target.id?s.minimumWords-4:s.targetWords),claimIds:input.sectionEvidenceAuthorities[i].claimIds
  }))};
 }
}});
assert.equal(calls,1);assert.equal(repository.build.state,'SCRIPT_GENERATED');
const replay=generationInputFromCheckpoint(repository.build);
assert.deepEqual(replay,admitted);
const report=evaluateCreatorScriptAcceptance({script:gen.generation.script,sectionPlan:[...admitted.sectionPlan],language:versioned.language,narrationAuthority:createCreatorScriptNarrationAuthority({editorialContext:admitted.editorialContext,creatorProvidedText:[versioned.strategy.topic,versioned.strategy.title,versioned.strategy.approvedStrategy]})});
console.log('REPAIR_REPORT',report.repairRequired,report.blockingViolations.map(x=>x.code),report.repairableViolations.map(x=>x.code),report.repairSectionIds);
assert.equal(report.repairRequired,true);assert.equal(report.blockingViolations.length,0);
const args={snapshot:versioned,script:gen.generation.script,sectionPlan:admitted.sectionPlan,report,attempt:1};
assert.throws(()=>createCreatorScriptBuildScriptRepairInput(args),/ORIGINAL_GENERATION_AUTHORITY_REQUIRED/);
const repair=createCreatorScriptBuildScriptRepairInput({...args,verifiedGenerationInput:replay});
assert.deepEqual(repair.sectionEvidenceAuthorities,replay.sectionEvidenceAuthorities);
assert.deepEqual(repair.sectionClaimRouting,replay.sectionClaimRouting);
const bad=structuredClone(gen.generation.script);bad.sections[2].claimIds=['claim-2'];
assert.throws(()=>createCreatorScriptBuildScriptRepairInput({...args,script:bad,verifiedGenerationInput:replay}),/REPAIR_PRIOR_CLAIM_OUTSIDE_AUTHORITY/);
assert.equal(createCreatorScriptBuildScriptRepairSemanticFingerprint(repair),createCreatorScriptBuildScriptRepairSemanticFingerprint(createCreatorScriptBuildScriptRepairInput({...args,verifiedGenerationInput:replay})));
const final=createFinalSemanticReviewInput(gen.generation.script,replay);
assert.throws(()=>createFinalSemanticReviewInput(bad,replay),/FINAL_SEMANTIC_REVIEW_INVALID/);
console.log('ACTUAL_GENERATION_CHECKPOINT_REPAIR_AUTHORITY_FINAL_SEMANTIC_SCOPE_PASS');
const inMemoryBefore=structuredClone(repository.build);
const badRepo=new MemoryRepository(inMemoryBefore,[...repository.operations.values()]);
const {repairProposal}=await import('../test-support/creator-script-repair-replay.mjs');
let invalidCalls=0;
await assert.rejects(runCreatorScriptBuildScriptRepairCoordinator({ownerId,buildId,dependencies:{repository:badRepo,getCurrentProjectRevision:async()=>revision,now:()=>repairNow,executeScriptRepair:async input=>{invalidCalls++;const target=input.repairSectionIds[0];const foreign=replay.sectionEvidenceAuthorities.find(a=>a.sectionId!==target&&a.claimIds.length&&a.claimIds.some(id=>!input.sectionEvidenceAuthorities.find(b=>b.sectionId===target).claimIds.includes(id))).claimIds.find(id=>!input.sectionEvidenceAuthorities.find(b=>b.sectionId===target).claimIds.includes(id));return repairProposal(input,{claimIds:[foreign]});}}}));
assert.equal(invalidCalls,1);
assert.notEqual(badRepo.build.state,'REPAIRED');
let repairCalls=0;
try{
 const repaired=await runCreatorScriptBuildScriptRepairCoordinator({ownerId,buildId,dependencies:{repository,getCurrentProjectRevision:async()=>revision,now:()=>repairNow,executeScriptRepair:async input=>{repairCalls++;assert.deepEqual(input.sectionEvidenceAuthorities,replay.sectionEvidenceAuthorities);return repairProposal(input);}}});
 assert.equal(repairCalls,3);assert.equal(repaired.build.checkpoints.repair.status,'COMPLETED');
 const replayed=await replayCreatorScriptBuildCompletedRepair({build:repaired.build,generation:gen.generation,repository});
 assert.deepEqual(replayed,repaired.repair);assert.equal(repairCalls,3);
 const tampered=structuredClone(repaired.build);tampered.checkpoints.script_generation.outputReference.result.sectionPlan[2].ownershipBoundary.owns.push('forged');
 await assert.rejects(replayCreatorScriptBuildCompletedRepair({build:tampered,generation:gen.generation,repository}));
 console.log('REPAIR_ACTUAL_RESULT',JSON.stringify({state:repaired.build.state,calls:repairCalls,summary:repaired.repair.reportSummary,replay:true,tamperRejected:true}));
 console.log('REPAIR_FINAL_SCOPE',createFinalSemanticReviewInput(repaired.repair.script,replay).scopes.length);
}catch(e){console.log('REPAIR_FIXTURE_NOT_FULLY_ACCEPTED',e.message,repository.build.state,repairCalls);throw e}
export {repair,replay};
