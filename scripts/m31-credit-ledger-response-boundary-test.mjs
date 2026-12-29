import assert from "node:assert/strict";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { CreditEngineError } from "../lib/credits/engine.ts";

// Load the exact repository methods with a fake RPC transport; no database,
// credential access, provider request or mutation of any real ledger.
const file = process.argv[2] || "lib/credits/supabaseCreditRepository.ts";
const raw = fs.readFileSync(file, "utf8");
const anchor = "type CreditRpcPayload = {";
assert.equal(raw.split(anchor).length, 2);
const body = stripTypeScriptTypes(raw.slice(raw.indexOf(anchor)), { mode: "strip" });
const declaration = "export class SupabaseCreditRepository";
assert.equal(body.split(declaration).length, 2);
let data, calls = [];
const createServerSupabaseClient = () => ({rpc: async (name, args) => {
  calls.push({ name, args });
  return { data: structuredClone(data), error: null };
}});
const Repository = new Function("CreditEngineError", "createServerSupabaseClient",
  body.replace(declaration, "class SupabaseCreditRepository") + "\nreturn SupabaseCreditRepository;")(
  CreditEngineError, createServerSupabaseClient);
const repo = new Repository();
const account = { user_id:"u", balance_credits:100, reserved_credits:10, available_credits:90,
  lifetime_granted_credits:120, lifetime_used_credits:20, updated_at:"now" };
const reservation = { id:"r", user_id:"u", operation_type:"test", provider:null,
  reference_id:null, reserved_credits:10, settled_credits:0, status:"reserved",
  idempotency_key:"id", provider_request_id:null, expires_at:"later", created_at:"now", updated_at:"now" };
const payload=()=>({account:{...account},reservation:{...reservation},idempotency_replay:false});
const reserveInput={userId:"u",credits:1,operationType:"test",idempotencyKey:"id"};
const settleInput={userId:"u",reservationId:"r",finalCredits:1};
const ops=[
  ["reserve",()=>repo.reserve(reserveInput)],
  ["settle",()=>repo.settle(settleInput)],
  ["markProviderDispatch",()=>repo.markProviderDispatch({userId:"u",reservationId:"r",providerRequestId:"task"})],
  ["release",()=>repo.release({userId:"u",reservationId:"r",reason:"test"})],
];
if(process.argv.includes("--baseline")){
  data={...account,balance_credits:null};assert.equal((await repo.getAccount("u")).balanceCredits,0);
  data={...account,balance_credits:JSON.parse("9007199254740993")};
  assert.equal(Number.isSafeInteger((await repo.getAccount("u")).balanceCredits),false);
  data=payload();data.reservation.settled_credits="1.5";
  assert.equal((await repo.settle(settleInput)).reservation.settledCredits,1.5);
  console.log("BASELINE_COERCION_DEFECTS=3/3 REPRODUCED");
} else {
  const deny=e=>e instanceof CreditEngineError && e.code==="CREDIT_OPERATION_FAILED";
  const invalid=[null,undefined,true,-1,1.5,"","1e3"," 1","01","9007199254740993",JSON.parse("9007199254740993"),Infinity,NaN];
  const accountFields=["balance_credits","reserved_credits","available_credits","lifetime_granted_credits","lifetime_used_credits"];
  const reservationFields=["reserved_credits","settled_credits"];
  let checks=0;
  for(const field of accountFields)for(const value of invalid){
    data={...account,[field]:value};await assert.rejects(repo.getAccount("u"),deny);checks++;
  }
  for(const field of reservationFields)for(const value of invalid){
    data=payload();data.reservation[field]=value;await assert.rejects(repo.reserve(reserveInput),deny);checks++;
  }
  for(const [name,operation] of ops){
    data=payload();data.account.lifetime_used_credits="9007199254740993";
    const before=calls.length;await assert.rejects(operation(),deny,name);
    assert.equal(calls.length,before+1);checks++;
    data=payload();const result=await operation();assert.equal(result.account.balanceCredits,100);checks++;
  }
  for(const value of [0,1,Number.MAX_SAFE_INTEGER,"0","1","9007199254740991"]){
    data={...account,balance_credits:value};
    assert.equal((await repo.getAccount("u")).balanceCredits,Number(value));checks++;
  }
  data=payload();data.idempotency_replay=true;
  assert.equal((await repo.reserve(reserveInput)).idempotencyReplay,true);checks++;
  console.log("M31_LEDGER_RESPONSE_BOUNDARY="+checks+"/"+checks+" PASS");
  console.log("MOCK_TRANSPORT_ONLY; NO REAL DATABASE; POST_COMMIT_RECONCILIATION_OPEN");
}
