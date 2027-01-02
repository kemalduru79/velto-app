import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createJiti} from "jiti";
import OpenAI from "openai";
import {responseFixture} from "./test-support/creator-script-responses-budget.mjs";

const f=JSON.parse(process.env.STEP237_FIXTURE);
assert.match(f.folder,/^\/tmp\/step236-pg-[^/]+$/);
const root=process.cwd(), run=promisify(execFile);
const q=x=>x===null?"null":"'"+String(x).replaceAll("'","''")+"'";
async function sql(statement){
  return (await run(process.env.VELTO_PG_BIN+"/psql",["-XqAt","-v","ON_ERROR_STOP=1","-h",f.folder,"-p","55483",
    "-U","velto_test","-d","postgres","-c",statement])).stdout.trim();
}
const events=[];
const rpc=async(name,params)=>{
  assert.match(name,/^velto_(script_budget_(count_admit|count_certify|reserve|reconcile)_v1|creator_editorial_(child_(request|finish|dispatch)_v1|proposal_dispatch_v2))$/);
  events.push(name);
  const args=Object.entries(params).map(([key,value])=>{
    assert.match(key,/^p(?:_[a-z_]+)?$/);
    return `${key}=>${q(value!==null&&typeof value==="object"?JSON.stringify(value):value)}${key==="p"||key==="p_failure"?"::jsonb":""}`;
  }).join(",");
  try{
    const x=await sql(`set role service_role; select to_jsonb(public.${name}(${args}));`);
    if(f.mode==="claim-lost"&&name.endsWith("proposal_dispatch_v2"))return {data:null,error:{message:"SIMULATED_COMMITTED_RECEIPT_LOST"}};
    return {data:x?JSON.parse(x):null,error:null};
  }catch(e){return {data:null,error:{message:e.stderr?.match(/ERROR:\s*([^\n]+)/)?.[1]??e.message}};}
};
globalThis.__step237RpcClient={rpc};
const j=createJiti(import.meta.url,{fsCache:false,alias:{"@/lib/supabase/server":root+"/scripts/test-support/step237-rpc-adapter.mjs","@":root,"server-only":root+"/lib/creator/projectState.ts"}});
const {creatorScriptBudgetLedger,creatorScriptCountLedger}=await j.import("../lib/creator/creatorScriptBuildBudgetRepository.server.ts");
const {createCreatorResponsesInputCertifier}=await j.import("../lib/creator/creatorScriptBuildInputCertification.ts");
const {SupabaseCreatorScriptBuildRepository}=await j.import("../lib/persistence/creatorScriptBuilds/repository.server.ts");
const {createCreatorScriptBuildEditorialRecoveryContext}=await j.import("../lib/creator/creatorScriptBuildEditorialAdjudicationRecovery.ts");
const {createCreatorScriptBuildProviderExecutors}=await j.import("../lib/creator/creatorScriptBuildProviders.server.ts");
const {CREATOR_OPENAI_RESPONSES_PRICE_VERSION}=await j.import("../lib/economics/pricingCatalog.ts");
let count=0,paid=0;
const sdk=new OpenAI({apiKey:"offline-inert",baseURL:"https://api.openai.com/v1",fetch:async(url,opt)=>{
  const body=JSON.parse(opt.body);
  assert.equal(await sql(`select coalesce(proposal_wire_version,'legacy') from velto_editorial_journal.child_slots where build_id=${q(f.build)} and kind='proposal'`),f.mode==="legacy"?"legacy":"support-reference-v1");
  if(String(url)==="https://api.openai.com/v1/responses/input_tokens"){
    count++;
    assert.equal(await sql(`select count(*) from velto_script_budget.count_attempts where build_id=${q(f.build)}`),String(count));
    if(f.mode==="count-error")throw Error("simulated disconnect");
    return Response.json({object:"response.input_tokens",input_tokens:12});
  }
  assert.equal(String(url),"https://api.openai.com/v1/responses");
  paid++;
  assert.equal(await sql(`select count(*) from velto_script_budget.attempts where build_id=${q(f.build)} and state='reserved'`),"1");
  if(f.mode==="unknown")throw Error("simulated disconnect after dispatch");
  const adjudication=body.text.format.name==="creator_script_build_claim_origin_adjudication";
  const claim={text:"The document reports a result.",claimType:"FACT",propositionKind:"document_assertion",
    origin:{referencedWork:"https://example.org/study",attributedEntity:null}};
  const evidence={spanId:"s",stance:"supports",contextNote:"Exact context"};
  const value=adjudication?{claims:[{claimId:"proposal-item-1",origin:claim.origin,propositionKind:claim.propositionKind}]}:
    {items:[f.mode==="legacy"?{claim,supportingEvidence:{spanId:"s",contextNote:"Exact context"},evidenceSelections:[]}:
      {claim,supportSpanId:"s",evidenceSelections:[evidence]}],unresolvedTopics:[]};
  return Response.json(responseFixture(body,value,{id:"resp_offline_"+paid}),{headers:{"x-request-id":"req_offline_"+paid}});
}});
const operationType="creator_script_build_editorial_proposal";
const budget={...creatorScriptBudgetLedger(rpc),ownerId:f.owner,projectId:f.project,buildId:f.build,
  tariff:CREATOR_OPENAI_RESPONSES_PRICE_VERSION,editorialModel:"gpt-6-luna",
  operationLimits:Object.fromEntries([operationType,"creator_script_build_claim_origin_adjudication"].map(op=>
    [op,{model:"gpt-6-luna",maxInputTokens:96000,maxOutputTokens:8192}])),
  certifyInputUpperBound:createCreatorResponsesInputCertifier(creatorScriptCountLedger(rpc),
    (body,options)=>sdk.responses.inputTokens.count(body,options))};
const value={version:"0.19E2A-editorial-request-v1",topic:"Offline",creatorProfile:{},
  sources:[{sourceId:"source",url:"https://example.org/study",title:"Study",sourceMetadata:{}}],
  sourceResearchPurposes:{},candidateSpans:[{spanId:"s",sourceId:"source",text:"The document reports a result.",evidenceSpecificity:"concrete_observation"}],
  verifiedEvidenceInventory:[{spanId:"s",requiredSpanIds:[]}]};
process.env.OPENAI_API_KEY="offline-inert";
globalThis.fetch=async(...args)=>sdk.fetch(...args);
const execute=(legacy=false)=>{
  const repository=new SupabaseCreatorScriptBuildRepository();
  const {context}=createCreatorScriptBuildEditorialRecoveryContext({repository,
    build:{ownerId:f.owner,buildId:f.build},parentOperationId:f.parent,assertAuthority:async()=>{}});
  return createCreatorScriptBuildProviderExecutors({ownerId:f.owner,projectId:f.project,responsesBudget:budget,
    offlineSupportReference:!legacy}).executeEditorialProposal(value,context);
};
const success=["success","legacy"].includes(f.mode);
if(success){
  let first;
  if(f.mode==="success"){
    const results=await Promise.allSettled([execute(),execute()]);
    assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
    assert.match(results.find(x=>x.status==="rejected").reason.message,/RECONCILIATION_REQUIRED/);
    first=results.find(x=>x.status==="fulfilled").value;
  }else first=await execute(true);
  assert(first);
  assert.deepEqual(await execute(),first);
}else{
  await assert.rejects(execute());
  const snapshot=[count,paid];
  await assert.rejects(execute());
  assert.deepEqual([count,paid],snapshot);
}
assert.equal(count,success?2:["expired","claim-lost"].includes(f.mode)?0:1);
assert.equal(paid,success?2:f.mode==="unknown"?1:0);
const state=await sql(`select coalesce(string_agg(state,',' order by state),'') from velto_script_budget.attempts where build_id=${q(f.build)}`);
assert.equal(state,success?"settled,settled":f.mode==="unknown"?"unresolved":"");
assert.equal(await sql(`select count(*) from velto_script_budget.count_attempts where build_id=${q(f.build)}`),String(count));
assert.equal(await sql(`select count(*) from velto_editorial_journal.child_slots where build_id=${q(f.build)} and kind='proposal'`),"1");
assert.equal(await sql(`select phase from velto_editorial_journal.child_slots where build_id=${q(f.build)} and kind='proposal'`),
  success?"COMPLETED":f.mode==="claim-lost"?"DISPATCHED":f.mode==="unknown"?"OUTCOME_UNCERTAIN":"FAILED");
console.log(f.mode,{count,paid,state,events});
