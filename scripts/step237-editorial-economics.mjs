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
const args=[f.owner,f.build,f.parent,f.child].map(q).join(",");
const events=[];
const rpc=async(name,{p})=>{
  assert.match(name,/^velto_script_budget_(count_admit|count_certify|reserve|reconcile)_v1$/);
  events.push(name);
  const x=await sql(`set role service_role; select public.${name}(${q(JSON.stringify(p))}::jsonb);`);
  return {data:x==="t"?true:x==="f"?false:x?JSON.parse(x):null,error:null};
};
const j=createJiti(import.meta.url,{fsCache:false,alias:{"@":root,"server-only":root+"/lib/creator/projectState.ts"}});
const {creatorScriptBudgetLedger,creatorScriptCountLedger}=await j.import("../lib/creator/creatorScriptBuildBudgetRepository.server.ts");
const {createCreatorResponsesInputCertifier}=await j.import("../lib/creator/creatorScriptBuildInputCertification.ts");
const {executeBudgetedCreatorScriptBuildResponse}=await j.import("../lib/creator/creatorScriptBuildOpenAIBudget.ts");
const {CREATOR_OPENAI_RESPONSES_PRICE_VERSION}=await j.import("../lib/economics/pricingCatalog.ts");
assert.equal(await sql(`set role service_role; select public.velto_creator_editorial_proposal_dispatch_v2(${args},'support-reference-v1');`),"support-reference-v1");
let count=0,paid=0,preDispatch;
const sdk=new OpenAI({apiKey:"offline-inert",baseURL:"https://api.openai.com/v1",fetch:async(url,opt)=>{
  const body=JSON.parse(opt.body);
  assert.equal(await sql(`select proposal_wire_version from velto_editorial_journal.child_slots where child_identity=${q(f.child)}`),"support-reference-v1");
  if(String(url)==="https://api.openai.com/v1/responses/input_tokens"){
    count++;
    assert.equal(await sql(`select count(*) from velto_script_budget.count_attempts where build_id=${q(f.build)}`),"1");
    if(f.mode==="count-error")throw Error("simulated disconnect");
    return Response.json({object:"response.input_tokens",input_tokens:12});
  }
  assert.equal(String(url),"https://api.openai.com/v1/responses");
  preDispatch();
  paid++;
  assert.equal(await sql(`select count(*) from velto_script_budget.attempts where build_id=${q(f.build)} and state='reserved'`),"1");
  if(f.mode==="unknown")throw Error("simulated disconnect after dispatch");
  return Response.json(responseFixture(body,{items:[]}),{headers:{"x-request-id":"req_offline"}});
}});
const operationType="creator_script_build_editorial_proposal";
const budget={...creatorScriptBudgetLedger(rpc),ownerId:f.owner,projectId:f.project,buildId:f.build,
  tariff:CREATOR_OPENAI_RESPONSES_PRICE_VERSION,editorialModel:"gpt-6-luna",
  operationLimits:{[operationType]:{model:"gpt-6-luna",maxInputTokens:96000,maxOutputTokens:8192}},
  certifyInputUpperBound:createCreatorResponsesInputCertifier(creatorScriptCountLedger(rpc),
    (body,options)=>sdk.responses.inputTokens.count(body,options))};
const execute=()=>executeBudgetedCreatorScriptBuildResponse({ownerId:f.owner,projectId:f.project,operationType,
  logicalOperationId:f.child,system:"Offline",user:{mode:f.mode},schemaName:"proof",schema:{type:"object"},
  temperature:0},budget,(body,options,guard)=>{preDispatch=guard;return sdk.responses.create(body,options);});
if(f.mode==="success")await execute(); else await assert.rejects(execute());
assert.equal(count,f.mode==="expired"?0:1);
assert.equal(paid,["success","unknown"].includes(f.mode)?1:0);
const state=await sql(`select state from velto_script_budget.attempts where build_id=${q(f.build)}`);
assert.equal(state,f.mode==="success"?"settled":f.mode==="unknown"?"unresolved":"");
await assert.rejects(sql(`set role service_role; select public.velto_creator_editorial_proposal_dispatch_v2(${args},'support-reference-v1');`),/SLOT_RECONCILIATION_REQUIRED/);
console.log(f.mode,{count,paid,state,events});
