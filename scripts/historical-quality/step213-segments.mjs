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

const counts=admitted.sectionPlan.map(s=>s.minimumWords);
const totalTarget=admitted.sectionPlan.reduce((n,s)=>n+s.targetWords,0);
counts[1]-=Math.max(12,counts.reduce((a,b)=>a+b,0)-Math.ceil(totalTarget*0.9)+12);
const headings=['Initial puzzle','Social recognition','Economic exchange','Memory and self','Purpose and bonds','Final synthesis'];
const tokens=['puzzle','esteem','currency','memory','purpose','synthesis'];
const gen=await runCreatorScriptBuildScriptGenerationCoordinator({ownerId,buildId,editorialReviewDecision:newDecision,dependencies:{
 repository,getCurrentProjectRevision:async()=>revision,now:()=>generationNow,
 executeScriptGeneration:async input=>({version:'0.19E3A-script-generation-proposal-v1',sections:input.sectionPlan.map((s,i)=>({heading:headings[i],text:textWithWords(tokens[i],counts[i]),claimIds:input.sectionEvidenceAuthorities[i].claimIds}))})}});
const replay=generationInputFromCheckpoint(repository.build);
const report=evaluateCreatorScriptAcceptance({script:gen.generation.script,sectionPlan:[...admitted.sectionPlan],language:versioned.language,narrationAuthority:createCreatorScriptNarrationAuthority({editorialContext:admitted.editorialContext,creatorProvidedText:[versioned.strategy.topic,versioned.strategy.title,versioned.strategy.approvedStrategy]})});
console.log('ADDITIVE_REPORT',report.duration.status,report.repairableViolations.map(x=>[x.code,x.diagnostics]),report.blockingViolations,report.repairSectionIds);
const repair=createCreatorScriptBuildScriptRepairInput({snapshot:versioned,script:gen.generation.script,sectionPlan:admitted.sectionPlan,report,attempt:1,verifiedGenerationInput:replay});
assert.equal(repair.mode,'additive');

let count=0;
const original=structuredClone(repository.build);const badRepo=new MemoryRepository(original,[...repository.operations.values()]);
await assert.rejects(runCreatorScriptBuildScriptRepairCoordinator({ownerId,buildId,dependencies:{repository:badRepo,getCurrentProjectRevision:async()=>revision,now:()=>repairNow,executeScriptRepair:async input=>{
 count++;
 const target=input.expansionTargets[0];const existing=input.currentScriptAuthority.sections.find(s=>s.id===target.sectionId).text;
 const sentence=existing.split(/(?<=[.!?])\s+/u).find(x=>x.split(/\s+/u).length>=5);
 assert.ok(sentence);
 return {version:'0.19E3B-script-repair-proposal-v2',mode:'additive',additions:[{sectionId:target.sectionId,placementAnchorId:target.availablePlacementAnchors[0].id,segments:[{text:sentence.split(/\s+/u).slice(0,Math.min(target.maxAdditionalWords,8)).join(' ')+'.',claimIds:[]}]}]};
}}}));
assert.equal(count,1);
assert.equal(badRepo.build.failure?.code,'HISTORICAL_THEME_SEGMENT_PREFIX_REJECTED');
let validCalls=0;let discardedWord='discarded999';
const result=await runCreatorScriptBuildScriptRepairCoordinator({ownerId,buildId,dependencies:{repository,getCurrentProjectRevision:async()=>revision,now:()=>repairNow,executeScriptRepair:async input=>{
 validCalls++;assert.equal(input.mode,'additive');
 return {version:'0.19E3B-script-repair-proposal-v2',mode:'additive',additions:input.expansionTargets.map(t=>({sectionId:t.sectionId,placementAnchorId:t.availablePlacementAnchors[0].id,segments:[
 {text:Array.from({length:t.requestedGainWords},(_,i)=>'fresh'+i).join(' ')+'.',claimIds:[]},
 {text:Array.from({length:t.maxAdditionalWords+1},(_,i)=>i===0?discardedWord:'discarded'+i).join(' ')+'.',claimIds:[]}
 ]}))};
}}});
assert.equal(validCalls,1);
assert.equal(result.repair.reportSummary.finalHardViolationCount,0);
assert.ok(result.repair.script.sections.every(s=>!s.text.includes(discardedWord)));
const old=gen.generation.script.sections.find(s=>s.id===repair.expansionTargets[0].sectionId);
const next=result.repair.script.sections.find(s=>s.id===old.id);
assert.ok(next.text.includes('fresh0'));assert.deepEqual(next.claimIds,old.claimIds);
console.log('ACTUAL_R4_F20_SEGMENT_PREFIX_OVERSHOOT_AND_REPETITION_PASS; one bounded call');
export {repair,replay};
