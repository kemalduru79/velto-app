import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createRequire } from "node:module";
import * as contract from "../lib/creator/creatorScriptBuildProviderContract.ts";
import * as creatorScript from "../lib/creator/creatorScript.ts";
import * as graph from "../lib/research/claimEvidenceGraph.ts";
import * as sourceAssessment from "../lib/research/sourceAssessment.ts";
import { canonicalResearchUrl } from "../lib/research/orchestratedResearch.ts";
import * as editorialGrounding from "../lib/creator/creatorScriptBuildEditorialGrounding.ts";
import * as editorialProposal from "../lib/research/editorialProposalV2.ts";
import * as editorialCompiler from "../lib/research/canonicalEditorialGraphCompiler.ts";
import { createEditorialEvidenceSpanCatalog } from "../lib/research/editorialEvidenceSpanCatalog.ts";
import { reconcileClaimPropositionAuthorities } from "../lib/research/claimPropositionAuthority.ts";
import { createCreatorScriptBuildEditorialRecoveryContext } from "../lib/creator/creatorScriptBuildEditorialAdjudicationRecovery.ts";
import { runCreatorScriptBuildResearchEditorialCoordinator as run, CreatorScriptBuildCoordinatorBlockedError, CreatorScriptBuildStageExecutionError } from "../lib/creator/creatorScriptBuildResearchEditorialCoordinator.ts";
import { createCreatorScriptBuildOperationId, canonicalCreatorScriptBuildJson } from "../lib/creator/creatorScriptBuild.ts";
import { ownerId, buildId, projectId, revision, clone, createSnapshot, buildRecord, MemoryRepository, authorityFixture, seedPendingEditorialParent } from "./test-support/creator-script-repair-replay.mjs";

import * as responsesBudget from "../lib/creator/creatorScriptBuildOpenAIBudget.ts";
import { budgetFixture, responseFixture, LUNA, TEST_OUTPUT_TOKENS } from "./test-support/creator-script-responses-budget.mjs";

const require = createRequire(import.meta.url);
const exports = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("lib/creator/creatorScriptBuildProviders.server.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports, URL, process: {env:{}}, require: name => {
  if (name === "./creatorScript.ts") return creatorScript;
  if (name === "node:crypto") return require(name);
  if (name === "./creatorScriptBuildProviderContract.ts") return contract;
  if (name === "./creatorScriptBuildResearchEditorialCoordinator.ts") return {CreatorScriptBuildStageExecutionError};
  if (name === "../research/claimEvidenceGraph.ts") return graph;
  if (name === "../research/sourceAssessment.ts") return sourceAssessment;
  if (name === "../research/orchestratedResearch.ts") return { canonicalResearchUrl };
  if (name === "./creatorScriptBuildEditorialGrounding.ts") return editorialGrounding;
  if (name === "../research/editorialProposalV2.ts") return editorialProposal;
  if (name === "../research/canonicalEditorialGraphCompiler.ts") return editorialCompiler;
  return {};
}});
const emptyOrigin = {attributedEntity:null,referencedWork:null};
const claim = Object.freeze({ text:"Memory contributes to identity.",claimType:"FACT",propositionKind:"world_state",origin:emptyOrigin });
const adjudication = (kind, origin=emptyOrigin) => ({claims:[{claimId:"proposal-item-1",propositionKind:kind,origin}]});
const children = repository => [...repository.operations.values()].filter(o => o.operationType === "creator_editorial_adjudication_attempt");
for (const [label, path] of [["Step226", process.env.VELTO_FROZEN_STEP226], ["Step229", process.env.VELTO_FROZEN_STEP229]]) {
  if (!path) continue;
  test(`${label} frozen normalized proposal is blocked before any adjudication reservation or dispatch`, async () => {
    const frozen = JSON.parse(fs.readFileSync(path, "utf8"));
    const research = frozen.creator_research_orchestration_v2.result;
    const candidateSpans = createEditorialEvidenceSpanCatalog(research.sources, research.requiredOriginalSources).spans;
    const proposal = frozen.creator_editorial_proposal_attempt.outcome;
    let adjudicationClaims = 0, reservations = 0, calls = 0;
    await assert.rejects(exports.executeCreatorScriptBuildEditorialProposalProvider({
      ownerId, projectId,
      value: {topic: "frozen", sources: research.sources, candidateSpans},
      recovery: {runStep: async step => {
        if (step.kind === "proposal") return proposal;
        adjudicationClaims++;
        reservations++;
        throw Error("unexpected adjudication reservation boundary");
      }},
      runJson: async () => {calls++; throw Error("unexpected provider dispatch");},
    }), e => e.code === "CREATOR_SCRIPT_BUILD_EDITORIAL_PROPOSAL_INVALID" &&
      e.diagnostics.reason === "EVIDENCE_SELECTION_CONFLICT" &&
      e.diagnostics.proposalItemIndex === (label === "Step226" ? 0 : 1));
    assert.deepEqual([adjudicationClaims, reservations, calls], [0, 0, 0]);
    for (const items of [proposal.items, frozen.creator_editorial_proposal_v2.proposal.items]) {
      assert.throws(() => editorialCompiler.compileCanonicalEditorialGraph({
        proposal: {items}, sources: research.sources, spanCatalog: candidateSpans, requireExactSource: true,
      }), /CANONICAL_EDITORIAL_EVIDENCE_SELECTION_CONFLICT/u);
    }
  });
}

test("exact evidence precheck agrees on identity without discarding context or stance", () => {
  const sources = [{sourceId:"source-a"}, {sourceId:"source-b"}];
  const spanCatalog = [{spanId:"span-a",sourceId:"source-a"},{spanId:"span-b",sourceId:"source-b"}];
  const a = {spanId:"span-a",sourceId:"source-a",stance:"supports",contextNote:"exact context"};
  const b = {spanId:"span-b",sourceId:"source-b",stance:"contextualizes",contextNote:null};
  const check = (...evidenceSelections) => editorialCompiler.findExactEditorialEvidenceSelectionViolation({
    proposal:{items:[{claim,evidenceSelections}]},sources,spanCatalog,
  })?.reason ?? null;
  for (const selections of [[a], [a,{...a}], [a,b]]) assert.equal(check(...selections),null);
  assert.equal(check(a,{...a,contextNote:null}),"EVIDENCE_SELECTION_CONFLICT");
  assert.equal(check(a,{...a,stance:"contradicts"}),"EVIDENCE_SELECTION_CONFLICT");
  assert.equal(check({...a,sourceId:"unknown"}),"SOURCE_NOT_FOUND");
  assert.equal(check({...a,spanId:"unknown"}),"SPAN_NOT_FOUND");
  assert.equal(check({...a,sourceId:"source-b"}),"SPAN_SOURCE_MISMATCH");
});
function setup(options={}) {
  const repository = options.repository || new MemoryRepository(buildRecord(createSnapshot(),{state:"REQUESTED",checkpoints:{}}));
  const requests=[];
  const deps = {repository,getCurrentProjectRevision:async()=>revision,now:()=>"2026-10-04T10:00:00.000Z",
    executeResearch:async()=>({sources:authorityFixture().graph.sources,lanes:[{laneId:"baseline",purpose:"baseline",required:true,status:"ready",sourceIds:authorityFixture().graph.sources.map(s=>s.sourceId)}]}),
    executeEditorialProposal:async(value,recovery)=>exports.executeCreatorScriptBuildEditorialProposalProvider({ownerId,projectId,value,recovery,
      runJson:async request=>{
        requests.push(clone(request));
        assert.equal(repository.build.resultAuthority,null);
        assert.equal(repository.build.checkpoints.persistence,undefined);
        if(request.operationType === "creator_script_build_editorial_proposal") {
          const span=value.candidateSpans[0];
          return {items:[{claim:clone(options.claim || claim),evidenceSelections:[{sourceId:span.sourceId,spanId:span.spanId,stance:"supports",contextNote:null}]}]};
        }
        const ordinal = requests.filter(r=>r.operationType === "creator_script_build_claim_origin_adjudication").length;
        if(options.provider) return options.provider(request,ordinal);
        return ordinal === 1 ? adjudication("ambiguous") : adjudication("world_state");
      }}),
  };
  return {repository,requests,deps,result:()=>run({ownerId,buildId,dependencies:deps})};
}
function diagnostic(operation) {return operation.resultReference.outcome.rejection;}
function assertComparison(d) {
  assert.equal(d.adjudicationOrdinal,1);
  assert.match(d.rejectionReason,/EDITORIAL_CLAIM_ORIGIN_AMBIGUOUS/u);
  const c=d.comparisons[0];
  assert.equal(c.proposalItemId,"proposal-item-1");assert.equal(c.claimText,claim.text);assert.equal(c.claimType,"FACT");
  assert.equal(c.initialKind,"world_state");assert.equal(c.adjudicatedKind,"ambiguous");
  assert.deepEqual(c.initialOrigin,emptyOrigin);assert.deepEqual(c.adjudicatedOrigin,emptyOrigin);
  assert.equal(c.kindMatches,false);assert.equal(c.originMatches,true);
  assert.equal(c.evidenceSelections.length,1);assert.ok(c.evidenceSelections[0].spanId);assert.ok(c.evidenceSelections[0].sourceId);
}

test("one durable abstention, one corrective retry, unchanged authority and normal editorial completion",async()=>{
  assert.throws(()=>reconcileClaimPropositionAuthorities({initialClaims:[{...claim,claimId:"proposal-item-1"}],adjudication:adjudication("ambiguous")}),/EDITORIAL_CLAIM_ORIGIN_AMBIGUOUS/u);
  const h=setup();const result=await h.result();assert.equal(result.build.state,"EDITORIAL_COMPILED");
  assert.equal(h.requests.length,3);const [a,b]=h.requests.filter(r=>r.operationType.includes("adjudication"));
  assert.notEqual(a.logicalOperationId,b.logicalOperationId);
  assert.equal(canonicalCreatorScriptBuildJson(a.user.claims),canonicalCreatorScriptBuildJson(b.user.claims));
  assert.equal(canonicalCreatorScriptBuildJson(a.user.sources),canonicalCreatorScriptBuildJson(b.user.sources));
  assert.equal(canonicalCreatorScriptBuildJson(a.user.candidateSpans),canonicalCreatorScriptBuildJson(b.user.candidateSpans));
  for(const phrase of ["previous answer was ambiguous","Ambiguity cannot be accepted","unchanged claim and evidence","Do not invent attribution","Do not force world_state","ambiguity may remain","fail closed"]) assert.ok(b.system.includes(phrase));
  const attempts=children(h.repository);assert.equal(attempts.length,2);
  assert.equal(attempts[0].resultReference.outcome.accepted,false);assertComparison(diagnostic(attempts[0]));
  assert.equal(attempts[1].resultReference.outcome.accepted,true);
  for(const operation of attempts) assert.equal(createCreatorScriptBuildOperationId(operation),operation.operationId);
  const second=setup();await second.result();assert.deepEqual(children(second.repository).map(o=>o.operationId),attempts.map(o=>o.operationId));
  const resumed=setup({repository:new MemoryRepository(clone(h.repository.build),clone([...h.repository.operations.values()]))});
  assert.equal((await resumed.result()).disposition,"ALREADY_ADVANCED");assert.equal(resumed.requests.length,0);
});

test("corrective attributed classification accepts only the existing monotonic primary upgrade",async()=>{
  const h=setup({provider:async(_request,ordinal)=>ordinal===1?adjudication("ambiguous"):adjudication("attributed_statement",{attributedEntity:"A. Reporter",referencedWork:null})});
  const result=await h.result();assert.equal(result.build.state,"EDITORIAL_COMPILED");
  assert.equal(result.editorial.graph.claims[0].propositionKind,"attributed_statement");
  assert.equal(graph.researchClaimRequiresPrimarySource(result.editorial.graph.claims[0]),true);
  assert.equal(children(h.repository).length,2);
});

for(const [name,response] of [
  ["repeated ambiguity",()=>adjudication("ambiguous")],
  ["malformed response",()=>({claims:[]})],
  ["invalid attributed authority",()=>adjudication("attributed_statement")],
  ["unapproved nonprimary disagreement",()=>adjudication("expert_synthesis")],
  ["malformed JSON",()=>{throw new CreatorScriptBuildStageExecutionError({category:"MODEL_CONTRACT",code:"CREATOR_SCRIPT_BUILD_PROVIDER_STRUCTURED_RESPONSE_INVALID",retryability:"NON_RETRYABLE"});}],
]) test(`${name} fails closed after exactly one corrective attempt with inspectable rejection`,async()=>{
  const h=setup({provider:async(_request,ordinal)=>ordinal===1?adjudication("ambiguous"):response()});
  await assert.rejects(h.result(),e=>e.code === "CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID");
  assert.equal(h.repository.build.state,"FAILED");assert.equal(h.requests.length,3);assert.equal(children(h.repository).length,2);
  assertComparison(diagnostic(children(h.repository)[0]));
  const failed=children(h.repository)[1];assert.equal(failed.resultReference.outcome.accepted,false);
  assert.equal(h.repository.build.failure.diagnostics.adjudicationOrdinal,2);
  assert.equal(h.repository.build.failure.diagnostics.adjudicationOperationId,failed.operationId);
  assert.equal(h.repository.build.resultAuthority,null);assert.equal(h.repository.build.checkpoints.persistence,undefined);
  const restored=setup({repository:new MemoryRepository(clone(h.repository.build),clone([...h.repository.operations.values()]))});
  const frozen=JSON.stringify(restored.repository.build);assert.equal((await restored.result()).disposition,"TERMINAL");
  assert.equal(restored.requests.length,0);assert.equal(JSON.stringify(restored.repository.build),frozen);
});

test("resume after first rejection reuses proposal and settled first adjudication",async()=>{
  const h=setup();const transition=h.repository.transitionOperation.bind(h.repository);let interrupted=false;
  h.repository.transitionOperation=async input=>{const result=await transition(input);
    if(!interrupted && input.resultReference?.outcome?.rejection?.adjudicationOrdinal===1){interrupted=true;throw new CreatorScriptBuildCoordinatorBlockedError({code:"SIMULATED_CRASH",buildId});}
    return result;
  };
  await assert.rejects(h.result(),e=>e.code === "SIMULATED_CRASH");assert.equal(h.requests.length,2);
  assert.equal(h.repository.build.state,"RESEARCH_READY");assertComparison(diagnostic(children(h.repository)[0]));
  const restored=setup({repository:new MemoryRepository(clone(h.repository.build),clone([...h.repository.operations.values()])),provider:async(request,ordinal)=>{
    assert.equal(ordinal,1);assert.equal(request.user.adjudicationOrdinal,2);return adjudication("world_state");
  }});
  assert.equal((await restored.result()).build.state,"EDITORIAL_COMPILED");assert.equal(restored.requests.length,1);
  assert.equal(children(restored.repository).length,2);
});

for(const failOrdinal of [1,2]) test(`unknown outcome at ordinal ${failOrdinal} blocks reconciliation without recalling settled calls`,async()=>{
  const h=setup({provider:async(_request,ordinal)=>{if(ordinal===failOrdinal)throw new Error("unknown provider outcome");return adjudication("ambiguous");}});
  await assert.rejects(h.result(),e=>e.code === "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED");
  assert.equal(h.repository.build.state,"RESEARCH_READY");assert.equal(children(h.repository).at(-1).state,"OUTCOME_UNCERTAIN");
  const restored=setup({repository:new MemoryRepository(clone(h.repository.build),clone([...h.repository.operations.values()]))});
  await assert.rejects(restored.result(),e=>e.code === "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED");assert.equal(restored.requests.length,0);
});

test("historical failed contracts cannot be reinterpreted or revived",async()=>{
  const h=setup();h.repository.build.state="FAILED";
  h.repository.build.snapshot.contractVersions.creatorScriptResearchEditorialCoordinator="0.19E2A";
  const frozen=JSON.stringify(h.repository.build);
  await assert.rejects(h.result(),/CONTRACT_MISMATCH/u);assert.equal(h.requests.length,0);assert.equal(JSON.stringify(h.repository.build),frozen);
});

test("unsafe primary downgrade never receives abstention recovery",async()=>{
  const h=setup();const initial={...claim,claimType:"RESEARCH_FINDING",propositionKind:"original_research_result",origin:{attributedEntity:null,referencedWork:"Research work"},claimId:"proposal-item-1"};
  const items=[{claim:initial,evidenceSelections:[]}];let calls=0;
  const recovery=createCreatorScriptBuildEditorialRecoveryContext({repository:h.repository,build:h.repository.build,parentOperationId: seedPendingEditorialParent(h.repository, "test-parent"),assertAuthority:async()=>{}}).context;
  await assert.rejects(contract.recoverCreatorScriptBuildEditorialAdjudication({proposal:{items},items,initialClaims:[initial],authority:{claims:[initial]},recovery,
    adjudicate:async()=>{calls++;return adjudication("world_state");}}),e=>e.code === "CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID");
  assert.equal(calls,1);assert.equal(children(h.repository).length,1);
  assert.equal(children(h.repository)[0].resultReference.outcome.recoverable,false);
});

for(const [name,response] of [
  ["abstention with unrelated origin change",adjudication("ambiguous",{attributedEntity:"Invented entity",referencedWork:null})],
  ["malformed first adjudication",{claims:[]}],
]) test(`${name} does not qualify for corrective retry`,async()=>{
  const h=setup({provider:async()=>clone(response)});
  await assert.rejects(h.result(),e=>e.code === "CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID");
  assert.equal(h.requests.length,2);assert.equal(children(h.repository).length,1);
  assert.equal(h.repository.build.state,"FAILED");
});

test("diagnostic artifacts exclude unrelated provider internals",async()=>{
  const h=setup({provider:async()=>({claims:[{...adjudication("ambiguous").claims[0],internalToken:"secret-synthetic-sentinel"}],internalPayload:"secret-synthetic-sentinel"})});
  await assert.rejects(h.result(),e=>e.code === "CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID");
  const artifacts=JSON.stringify([...h.repository.operations.values()]);
  assert.ok(!artifacts.includes("secret-synthetic-sentinel"));
  assert.equal(children(h.repository).length,1);
  const d=diagnostic(children(h.repository)[0]);assert.equal(d.comparisons[0].claimText,claim.text);
});

test("retry identities bind build, item, ordinal, authority, and rejection reason",async()=>{
  const step={kind:"adjudication",ordinal:2,authority:{claims:[{...claim,claimId:"proposal-item-1"}],sources:[{sourceId:"source-1"}],candidateSpans:[{spanId:"span-1",text:"Evidence"}]},priorRejection:{rejectionReason:"ambiguous"}};
  const id=async(options={})=>{
    const h=setup();if(options.buildId)h.repository.build.buildId=options.buildId;
    const context=createCreatorScriptBuildEditorialRecoveryContext({repository:h.repository,build:h.repository.build,parentOperationId: seedPendingEditorialParent(h.repository, "parent"),assertAuthority:async()=>{}}).context;
    await context.runStep(options.step || clone(step),async operationId=>({operationId}));
    return children(h.repository)[0].operationId;
  };
  const original=await id();assert.equal(await id(),original);
  assert.notEqual(await id({buildId:"40000000-0000-4000-8000-000000000003"}),original);
  for(const mutate of [
    s=>{s.ordinal=1;},s=>{s.authority.claims[0].claimId="proposal-item-2";},
    s=>{s.authority.claims[0].text="Changed claim";},s=>{s.authority.candidateSpans[0].text="Changed evidence";},
    s=>{s.authority.sources[0].sourceId="changed-source";},s=>{s.priorRejection.rejectionReason="other-rejection";},
  ]) {const changed=clone(step);mutate(changed);assert.notEqual(await id({step:changed}),original);}
});

test("replayed recoverable flag cannot authorize unrelated authority disagreement",async()=>{
  const h=setup();const transition=h.repository.transitionOperation.bind(h.repository);
  h.repository.transitionOperation=async input=>{const result=await transition(input);
    if(input.resultReference?.outcome?.rejection?.adjudicationOrdinal===1)throw new CreatorScriptBuildCoordinatorBlockedError({code:"SIMULATED_CRASH",buildId});
    return result;
  };
  await assert.rejects(h.result(),e=>e.code === "SIMULATED_CRASH");
  const operations=clone([...h.repository.operations.values()]);
  operations.find(o=>o.operationType === "creator_editorial_adjudication_attempt").resultReference.outcome.adjudication=adjudication("expert_synthesis");
  const restored=setup({repository:new MemoryRepository(clone(h.repository.build),operations)});
  await assert.rejects(restored.result(),e=>e.code === "CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID");
  assert.equal(restored.requests.length,0);
});

for(const mode of ["success","unknown","sdk-success","sdk-expired","sdk-reference"]) test(`editorial dispatch through ${mode}`,async t=>{
  const unknown=mode==="unknown";
  const useSdk=mode.startsWith("sdk-");
  const requests=[];
  const RealOpenAI=require("openai").default;
  let wall=1_800_000_000_000;
  if(useSdk)t.mock.method(Date,"now",()=>wall);
  let deadline;
  class OfflineOpenAI extends RealOpenAI {
    async fetchWithTimeout(...args){
      if(mode==="sdk-expired")wall=deadline;
      return super.fetchWithTimeout(...args);
    }
  }
  const offlineFetch=async(url,init)=>{
    assert.equal(String(url),"https://api.openai.com/v1/responses");
    assert.equal(init.redirect,"error");
    const request=JSON.parse(init.body);
    const proposal=request.text.format.name==="creator_script_build_editorial_proposal";
    if(proposal && mode==="sdk-reference"){
      const branch=request.text.format.schema.properties.items.items.anyOf[0];
      assert.deepEqual(clone(branch.properties.supportSpanId.enum),["span"]);
      assert.equal(Object.hasOwn(branch.properties,"supportingEvidence"),false);
    }else if(proposal){
      assert.match(request.input[0].content,/each source\/span pair only once across supportingEvidence and evidenceSelections/);
      assert.match(request.input[0].content,/one contextNote on its sole selection/);
      assert.match(request.input[0].content,/Keep all other distinct passages needed to support the claim/);
    }
    requests.push({request});
    const value=proposal && mode==="sdk-reference"
      ?{items:[{claim,supportSpanId:"span",evidenceSelections:[{spanId:"span",stance:"supports",contextNote:"SDK context"}]}],unresolvedTopics:[]}
      :proposal
      ?{items:[{claim,evidenceSelections:[{sourceId:"source",spanId:"span",stance:"supports",contextNote:null}]}]}
      :adjudication("world_state");
    return Response.json(responseFixture(request,value));
  };
  class FakeOpenAI {responses={create:async(request,options)=>{
    requests.push({request:clone(request),options:clone(options)});
    assert.equal(options.maxRetries,0);
    assert.equal(request.max_output_tokens,TEST_OUTPUT_TOKENS);
    assert.equal(request.truncation,"disabled");
    assert.equal(request.model,LUNA);
    assert.equal(request.service_tier,"default");
    assert.equal(request.reasoning.effort,"low");
    assert.equal(Object.hasOwn(request,"temperature"),false);
    const user=JSON.parse(request.input[1].content);
    if(request.text.format.name === "creator_script_build_editorial_proposal")return responseFixture(request,{items:[{claim,evidenceSelections:[{sourceId:"source",spanId:"span",stance:"supports",contextNote:null}]}]});
    if(unknown)throw new Error("synthetic unknown outcome");
    return responseFixture(request,adjudication(user.adjudicationOrdinal===2?"world_state":"ambiguous"));
  }};}
  const provider={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("lib/creator/creatorScriptBuildProviders.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
    exports:provider,URL,fetch:offlineFetch,process:{env:{OPENAI_API_KEY:"inert-test-only"}},require:name=>{
      if(name === "./creatorScript.ts")return creatorScript;
      if(name === "node:crypto")return require(name);
      if(name === "openai")return {default:useSdk?OfflineOpenAI:FakeOpenAI};
      if(name === "./creatorScriptBuildProviderContract.ts")return contract;
      if(name === "./creatorScriptBuildResearchEditorialCoordinator.ts")return {CreatorScriptBuildStageExecutionError};
      if(name === "../research/claimEvidenceGraph.ts")return graph;
      if(name === "../research/sourceAssessment.ts")return sourceAssessment;
      if(name === "../research/orchestratedResearch.ts")return {canonicalResearchUrl};
      if(name === "./creatorScriptBuildEditorialGrounding.ts")return editorialGrounding;
      if(name === "../research/editorialProposalV2.ts")return editorialProposal;
      if(name === "../research/canonicalEditorialGraphCompiler.ts")return editorialCompiler;
      if(name === "./creatorScriptBuildOpenAIBudget.ts")return responsesBudget;
      return {};
    },
  });
  const h=setup();const recovery=createCreatorScriptBuildEditorialRecoveryContext({repository:h.repository,build:h.repository.build,parentOperationId: seedPendingEditorialParent(h.repository, "parent"),assertAuthority:async()=>{}}).context;
  if(mode==="sdk-reference")h.repository.admitVersionedEditorialProposalDispatch=async scope=>{
    await h.repository.admitEditorialChildDispatch(scope);
    return "support-reference-v1";
  };
  const value={version:"0.19E2A-editorial-request-v1",topic:"memory",creatorProfile:{},sources:[{sourceId:"source"}],sourceResearchPurposes:{},candidateSpans:[{sourceId:"source",spanId:"span",text:"Memory contributes to identity.",evidenceSpecificity:"concrete_observation"}]};
  if(mode==="sdk-reference"){
    value.sources=[{...authorityFixture().graph.sources[0],sourceId:"source",url:"https://example.org/memory"}];
    value.verifiedEvidenceInventory=[{spanId:"span",requiredSpanIds:[]}];
  }
  const {budget,ledger}=budgetFixture({ownerId,projectId,buildId,ceiling:20_000,limits:Object.fromEntries([
    "creator_script_build_editorial_proposal","creator_script_build_claim_origin_adjudication",
  ].map(op=>[op,{model:LUNA,maxInputTokens:96_000,maxOutputTokens:TEST_OUTPUT_TOKENS}]))});
  budget.editorialModel=LUNA;
  if(useSdk){
    const reserve=budget.reserve;
    budget.reserve=async input=>{
      const held=await reserve(input);
      deadline=wall+1000;
      return {...held,dispatchBeforeMs:deadline};
    };
  }
  const executors=provider.createCreatorScriptBuildProviderExecutors({ownerId,projectId,responsesBudget:budget,offlineSupportReference:mode==="sdk-reference"});
  const execute=()=>executors.executeEditorialProposal(value,recovery);
  if(mode==="sdk-expired"){
    await assert.rejects(execute());
    assert.equal(requests.length,0);
    assert.equal(ledger.size,1);
    assert.equal([...ledger.values()][0].settlement.reason,"CERTIFICATE_EXPIRED_BEFORE_SEND");
    return;
  }
  if(mode==="sdk-success"||mode==="sdk-reference"){
    const {proposal}=await execute();
    assert.equal(proposal.items[0].claim.propositionKind,"world_state");
    if(mode==="sdk-reference")assert.equal(proposal.items[0].evidenceSelections[0].contextNote,"SDK context");
    assert.equal(requests.length,2);
    assert.equal(ledger.size,2);
    return;
  }
  if(unknown){await assert.rejects(execute(),e=>e.code === "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED");assert.equal(requests.length,2);
    await assert.rejects(execute(),e=>e.code === "CREATOR_SCRIPT_BUILD_OPERATION_RECONCILIATION_REQUIRED");assert.equal(requests.length,2);
  }else{assert.equal((await execute()).proposal.items[0].claim.propositionKind,"world_state");assert.equal(requests.length,3);
    await execute();assert.equal(requests.length,3);}
  assert.equal(ledger.size,requests.length);
  assert.equal([...ledger.values()].filter(entry=>entry.settlement.state==="unresolved").length,unknown?1:0);
});

test("full claim comparison survives bounded failure diagnostics without truncation",async()=>{
  const text="Memory contributes to identity. ".repeat(30).trim();assert.ok(text.length>600);
  const h=setup({claim:{...claim,text},provider:async()=>adjudication("ambiguous")});
  await assert.rejects(h.result(),e=>e.code === "CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID");
  for(const attempt of children(h.repository))assert.equal(diagnostic(attempt).comparisons[0].claimText,text);
  const referenced=h.repository.operations.get(h.repository.build.failure.diagnostics.adjudicationOperationId);
  assert.equal(diagnostic(referenced).comparisons[0].claimText,text);
});

// Synthetic reproduction of the observed same-kind, same-work entity omission.
const researchOrigin = {attributedEntity:"Example Research Institute",referencedWork:"Example originating study"};
const researchClaim = {...claim,propositionKind:"original_research_result",origin:researchOrigin};
test("research entity omission gets one durable correction without accepting the omission",async()=>{
  const h=setup({claim:researchClaim,provider:async(request,ordinal)=>{
    assert.ok(request.system.includes("preserve the supplied attributedEntity exactly"));
    if(ordinal===2){
      assert.ok(request.system.includes("omitted entity"));
      assert.equal(request.user.previousRejection.comparisons[0].adjudicatedOrigin.attributedEntity,null);
      assert.deepEqual(request.user.claims[0].origin,researchOrigin);
    }
    return adjudication("original_research_result",ordinal===1?{...researchOrigin,attributedEntity:null}:researchOrigin);
  }});
  const result=await h.result();
  assert.equal(result.build.state,"EDITORIAL_COMPILED");
  const attempts=children(h.repository);
  assert.equal(attempts.length,2);
  assert.equal(attempts[0].resultReference.outcome.accepted,false);
  assert.equal(attempts[0].resultReference.outcome.recoverable,true);
  assert.equal(attempts[1].resultReference.outcome.accepted,true);
  const before=h.requests.length;
  await h.result();
  assert.equal(h.requests.length,before,"settled work must not call provider again");
});
for(const [name,origin,expectedCalls] of [
  ["repeated omission",{...researchOrigin,attributedEntity:null},2],
  ["substituted entity",{...researchOrigin,attributedEntity:"Other Institute"},1],
  ["changed work",{...researchOrigin,attributedEntity:null,referencedWork:"Other work"},1],
  ["removed work",{attributedEntity:null,referencedWork:null},1],
]) test(`research attribution ${name} remains fail closed`,async()=>{
  const h=setup({claim:researchClaim,provider:async()=>adjudication("original_research_result",origin)});
  await assert.rejects(h.result(),e=>e.code === "CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID");
  assert.equal(h.repository.build.state,"FAILED");
  assert.equal(h.repository.build.failure.code,"CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID");
  assert.equal(children(h.repository).length,expectedCalls);
  assert.equal(h.repository.build.resultAuthority,null);
  assert.equal(h.repository.build.checkpoints.persistence,undefined);
});
test("entity omission cannot be directly reconciled or accepted",()=>{
  assert.throws(()=>reconcileClaimPropositionAuthorities({initialClaims:[{...researchClaim,claimId:"proposal-item-1"}],
    adjudication:adjudication("original_research_result",{...researchOrigin,attributedEntity:null})}),/EDITORIAL_CLAIM_ORIGIN_DISAGREEMENT/u);
});

test("resume research entity correction reuses settled proposal and rejected first answer",async()=>{
  const h=setup({claim:researchClaim,provider:async()=>adjudication("original_research_result",{...researchOrigin,attributedEntity:null})});
  const transition=h.repository.transitionOperation.bind(h.repository);
  h.repository.transitionOperation=async input=>{
    const result=await transition(input);
    if(input.resultReference?.outcome?.rejection?.adjudicationOrdinal===1)
      throw new CreatorScriptBuildCoordinatorBlockedError({code:"SIMULATED_CRASH",buildId});
    return result;
  };
  await assert.rejects(h.result(),e=>e.code === "SIMULATED_CRASH");
  const restored=setup({repository:new MemoryRepository(clone(h.repository.build),clone([...h.repository.operations.values()])),
    provider:async request=>{
      assert.equal(request.user.adjudicationOrdinal,2);
      return adjudication("original_research_result",researchOrigin);
    }});
  assert.equal((await restored.result()).build.state,"EDITORIAL_COMPILED");
  assert.equal(restored.requests.length,1);
  assert.equal(children(restored.repository).length,2);
});

const requiredDocument = {
  ...authorityFixture().graph.sources[0],
  url: "https://studies.example.org/outcomes/2018",
  title: "Long-Term Outcomes 2018",
  author: "Research Institute",
  publisher: "studies.example.org",
  sourceMetadata: { provenanceVerified: true, provenanceKind: "government_publication" },
};
const institutionalClaim = {
  text: "The 2018 assessment projects avoiding 0.2–0.4°C of warming in 2100 under full compliance.",
  claimType: "RESEARCH_FINDING",
  propositionKind: "document_assertion",
  origin: { attributedEntity: requiredDocument.author, referencedWork: requiredDocument.url },
};

function requiredDocumentProposal({ source = requiredDocument, proposed = institutionalClaim, respond, citation = true }) {
  const h = setup();
  const recovery = createCreatorScriptBuildEditorialRecoveryContext({
    repository: h.repository, build: h.repository.build, parentOperationId: seedPendingEditorialParent(h.repository, "required-document"),
    assertAuthority: async () => {},
  }).context;
  const span = {
    spanId: "required-document-span", sourceId: source.sourceId,
    text: institutionalClaim.text,
    evidenceSpecificity: "concrete_observation",
  };
  const candidateSpans = [span];
  if (citation) candidateSpans.push({
    ...span, spanId: "bibliographic-credit-span", text: `${requiredDocument.author}, ${requiredDocument.title}, 2018.`,
  });
  const selections = [{ sourceId: source.sourceId, spanId: span.spanId, stance: "supports", contextNote: null }];
  const requests = [];
  const result = () => exports.executeCreatorScriptBuildEditorialProposalProvider({
    ownerId, projectId, recovery,
    value: {
      version: "0.19E2A-editorial-request-v1", topic: "Long-term outcomes", creatorProfile: {},
      sources: [source], sourceResearchPurposes: {}, candidateSpans,
      researchIntent: { requiredSourceUrls: [source.url] },
    },
    runJson: async request => {
      requests.push(clone(request));
      return request.schemaName === "creator_script_build_editorial_proposal" ?
        { items: [{ claim: clone(proposed), evidenceSelections: selections }] } : respond(request);
    },
  });
  return { requests, result, selections };
}

test("required document preserves verified institutional credit, exact work, claim text and evidence", async () => {
  const h = requiredDocumentProposal({ respond: () => adjudication("document_assertion", institutionalClaim.origin) });
  const { proposal } = await h.result();
  assert.deepEqual(clone(proposal.items[0]), { claim: institutionalClaim, evidenceSelections: h.selections });
  assert.match(h.requests[0].system, /exact canonical document URL/u);
  assert.match(h.requests[1].system, /preserve its supported institutional credit exactly/u);
});

test("required document permits explicitly absent optional credit with unchanged work and claim", async () => {
  const origin = { ...institutionalClaim.origin, attributedEntity: null };
  const proposed = { ...institutionalClaim, origin };
  const h = requiredDocumentProposal({
    source: { ...requiredDocument, author: null, sourceMetadata: {} }, citation: false, proposed,
    respond: () => adjudication("document_assertion", origin),
  });
  const { proposal } = await h.result();
  assert.deepEqual(clone(proposal.items[0]), { claim: proposed, evidenceSelections: h.selections });
});

for (const [name, response] of [
  ["dropped required credit", adjudication("document_assertion", { ...institutionalClaim.origin, attributedEntity: null })],
  ["omitted origin key", adjudication("document_assertion", { referencedWork: requiredDocument.url })],
  ["substituted institution", adjudication("document_assertion", { ...institutionalClaim.origin, attributedEntity: "Other Institution" })],
  ["institutional credit reclassified as quoted speech", adjudication("attributed_statement", institutionalClaim.origin)],
  ["assessment substituted", adjudication("document_assertion", { ...institutionalClaim.origin, referencedWork: "Long-Term Outcomes 2022" })],
]) test(`required-document adjudication rejects ${name} without retry`, async () => {
  const h = requiredDocumentProposal({ respond: () => clone(response) });
  await assert.rejects(h.result(), error => error.code === "CREATOR_SCRIPT_BUILD_CLAIM_ORIGIN_ADJUDICATION_INVALID");
  assert.equal(h.requests.length, 2);
});

test("out-of-contract adjudicator text cannot overwrite figures, units, year or conditions", async () => {
  const h = requiredDocumentProposal({ respond: () => ({ claims: [{
    ...adjudication("document_assertion", institutionalClaim.origin).claims[0],
    text: "Avoids 0.8°C by 2050 under any conditions.",
  }] }) });
  const { proposal } = await h.result();
  assert.deepEqual(clone(proposal.items[0]), { claim: institutionalClaim, evidenceSelections: h.selections });
});

for (const [name, input] of [
  ["frozen source has no named author", { source: { ...requiredDocument, author: null, sourceMetadata: {} } }],
  ["same-source bibliographic credit missing", { citation: false }],
  ["host identified as speaker", {
    proposed: { ...institutionalClaim, propositionKind: "attributed_statement",
      origin: { ...institutionalClaim.origin, attributedEntity: requiredDocument.publisher.toUpperCase() } },
  }],
]) test(`required document rejects unsupported proposed credit: ${name}`, async () => {
  const h = requiredDocumentProposal({ ...input, respond: () => assert.fail("unverified proposal must stop before adjudication") });
  await assert.rejects(h.result(), error => error.code === "CREATOR_SCRIPT_BUILD_REQUIRED_DOCUMENT_ATTRIBUTION_UNVERIFIED");
  assert.equal(h.requests.length, 1);
});

test("required document rejects institutional attribution first introduced by an otherwise permitted primary upgrade", async () => {
  const h = requiredDocumentProposal({
    source: { ...requiredDocument, author: null, sourceMetadata: {} },
    proposed: { ...institutionalClaim, claimType: "FACT", propositionKind: "world_state", origin: emptyOrigin },
    respond: () => adjudication("document_assertion", institutionalClaim.origin),
  });
  await assert.rejects(h.result(), error => error.code === "CREATOR_SCRIPT_BUILD_REQUIRED_DOCUMENT_ATTRIBUTION_UNVERIFIED");
  assert.equal(h.requests.length, 2);
});

function evidenceBoundProposal(change = () => {}, referenceWire = false) {
  const h = setup();
  if(referenceWire)h.repository.admitVersionedEditorialProposalDispatch=async scope=>{
    await h.repository.admitEditorialChildDispatch(scope);
    return "support-reference-v1";
  };
  const recovery = createCreatorScriptBuildEditorialRecoveryContext({
    repository: h.repository, build: h.repository.build, parentOperationId: seedPendingEditorialParent(h.repository, "verified-inventory"),
    assertAuthority: async () => {},
  }).context;
  const source = { ...requiredDocument, sourceId: "verified-document" };
  const discovery = { ...source, sourceId: "discovery", url: "https://example.org/synopsis" };
  const candidateSpans = [
    { spanId: "schedule", sourceId: source.sourceId, text: "Group 1 and Group 2 schedules through 2047" },
    { spanId: "footnote", sourceId: source.sourceId, text: "Listed exceptions change 2020 reductions." },
    { spanId: "summary", sourceId: discovery.sourceId, text: "An unverified synopsis." },
  ].map(span => ({ ...span, evidenceSpecificity: "concrete_observation" }));
  const boundedClaim = {
    ...institutionalClaim, text: "The document sets different timetables and specifies exceptions.",
    origin: { attributedEntity: null, referencedWork: source.url },
  };
  const response = { items: [{ claim: boundedClaim, supportingEvidence: { spanId: "schedule", contextNote: null },
    evidenceSelections: [{ spanId: "footnote", contextNote: null, stance: "supports" }] }],
    unresolvedTopics: [{ topic: "Subsequent enforcement", reason: "No verified enforcement records." }] };
  change(response);
  const requests = [];
  const result = () => exports.executeCreatorScriptBuildEditorialProposalProvider({
    ownerId, projectId, recovery, offlineSupportReference: referenceWire,
    value: { version: "0.19E2A-editorial-request-v1", topic: "Reduction schedules", creatorProfile: {},
      sources: [source, discovery], sourceResearchPurposes: { [source.sourceId]: ["primary_source"], [discovery.sourceId]: ["baseline"] },
      candidateSpans, verifiedEvidenceInventory: [
        { spanId: "schedule", requiredSpanIds: ["footnote"] }, { spanId: "footnote", requiredSpanIds: [] },
      ] },
    runJson: async request => {
      requests.push(clone(request));
      if (request.schemaName === "creator_script_build_editorial_proposal") return response;
      return adjudication("document_assertion", boundedClaim.origin);
    },
  });
  return { result, requests, source, operations: h.repository.operations };
}

test("verified editorial proposal uses span-owned sources and holds explicit gaps outside canonical claims", async () => {
  const fixture = evidenceBoundProposal();
  const result = await fixture.result();
  const [provider, review] = fixture.requests;
  assert.equal(fixture.requests.length, 2);
  assert.deepEqual(provider.user.sources.map(source => source.sourceId), [fixture.source.sourceId]);
  assert.deepEqual(provider.user.candidateSpans.map(span => span.spanId), ["schedule", "footnote"]);
  const [requiresSupport] = provider.schema.properties.items.items.anyOf;
  assert.deepEqual(requiresSupport.properties.supportingEvidence.properties.spanId.enum, ["schedule", "footnote"]);
  const selectionSchema = requiresSupport.properties.evidenceSelections.items;
  assert.deepEqual(selectionSchema.required, ["spanId", "stance", "contextNote"]);
  assert.deepEqual(selectionSchema.properties.spanId.enum, ["schedule", "footnote"]);
  assert.deepEqual(review.user.candidateSpans, provider.user.candidateSpans);
  assert.equal(result.proposal.items.length, 1);
  assert(result.proposal.items[0].evidenceSelections.every(selection => selection.sourceId === fixture.source.sourceId));
  const persisted = [...fixture.operations.values()].find(operation => operation.operationType === "creator_editorial_proposal_attempt");
  assert.equal(persisted.resultReference.outcome.unresolvedTopics[0].topic, "Subsequent enforcement");
  assert.equal(result.proposal.unresolvedTopics, undefined);
});

test("verified editorial proposal rejects forged, discovery and incomplete table references before adjudication", async () => {
  for (const alter of [
    draft => { draft.items[0].supportingEvidence.spanId = "forged"; },
    draft => { draft.items[0].supportingEvidence.spanId = "summary"; },
    draft => { draft.items[0].supportingEvidence.sourceId = "discovery"; },
    draft => { draft.items[0].evidenceSelections.pop(); },
    draft => { draft.items[0].evidenceSelections[0].stance = "contextualizes"; },
    draft => { draft.items[0].supportingEvidence = null; },
    draft => { draft.items[0].claim.origin.referencedWork = "https://example.org/synopsis"; },
    draft => { draft.unresolvedTopics[0].reason = " "; },
    draft => { draft.items = []; },
  ]) {
    const fixture = evidenceBoundProposal(alter);
    await assert.rejects(fixture.result(), /CREATOR_SCRIPT_BUILD_(?:VERIFIED_PROPOSAL_EVIDENCE_INVALID|EDITORIAL_PROPOSAL_INVALID)/u);
    assert.equal(fixture.requests.length, 1);
  }
});

function toSupportReference(draft) {
  const item=draft.items[0];
  const {supportingEvidence}=item;
  delete item.supportingEvidence;
  item.supportSpanId=supportingEvidence.spanId;
  item.evidenceSelections.push({...supportingEvidence,stance:"supports"});
}

test("offline reference wire preserves the exact canonical prose proposal and schema owner", async () => {
  const legacy=evidenceBoundProposal();
  const revised=evidenceBoundProposal(toSupportReference,true);
  assert.deepEqual(clone((await revised.result()).proposal),clone((await legacy.result()).proposal));
  const branch=revised.requests[0].schema.properties.items.items.anyOf[0];
  assert.deepEqual(branch.properties.supportSpanId.enum,["schedule","footnote"]);
  assert.equal(Object.hasOwn(branch.properties,"supportingEvidence"),false);
  assert(branch.required.includes("supportSpanId"));
});

test("offline reference wire rejects missing, unknown, duplicated and non-support references before adjudication", async () => {
  for(const change of [
    item=>{delete item.supportSpanId;},
    item=>{item.supportSpanId="unknown";},
    item=>{item.supportSpanId=null;},
    item=>{item.evidenceSelections.at(-1).stance="contextualizes";},
    item=>{item.evidenceSelections.push({...item.evidenceSelections.at(-1),contextNote:"different"});},
    item=>{item.claim.origin.referencedWork="https://example.org/other";},
  ]){
    const f=evidenceBoundProposal(draft=>{toSupportReference(draft);change(draft.items[0]);},true);
    await assert.rejects(f.result(),/CREATOR_SCRIPT_BUILD_(?:VERIFIED_PROPOSAL_EVIDENCE_INVALID|EDITORIAL_PROPOSAL_INVALID)/u);
    assert.equal(f.requests.length,1);
  }
});
