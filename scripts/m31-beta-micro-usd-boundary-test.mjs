import assert from "node:assert/strict";
import { roundBetaUsdToMicroUsd as round } from "../lib/economics/betaMicroUsd.ts";
import { evaluateBetaProviderBudgetPreflight as assess } from "../lib/economics/betaProviderBudgetPreflight.ts";
import { requestBetaBudgetReservation as reserve } from "../lib/economics/betaBudgetReservationAdapter.ts";

let checks = 0;
const check = async (name, f) => { await f(); checks++; console.log("PASS:", name); };
const base = { hardCapUsd: 0.000075, committedExposureUsd: 0,
  estimatedDispatchCostUsd: 0.00007500000000000001,
  aggregationComplete: true, unknownCostOperations: 0 };
const request = { ownerUserId: "00000000-0000-4000-8000-000000000002",
  attemptKey: "op:1", requestSha256: "a".repeat(64), upperBoundCostUsd: 0.00007500000000000001 };
await check("request rounded upward cannot pass 75 micro-USD cap", () => assert.deepEqual(assess(base), {state:"BLOCKED",reason:"HARD_CAP_EXCEEDED"}));
await check("cap rounded downward cannot authorize 5 micro-USD", () => assert.equal(assess({...base,hardCapUsd:0.0000049999999999999996,estimatedDispatchCostUsd:0.000005}).state,"BLOCKED"));
await check("committed exposure rounded upward cannot understate consumption", () => assert.equal(assess({...base,hardCapUsd:0.0001,committedExposureUsd:0.00007500000000000001,estimatedDispatchCostUsd:0.000025}).state,"BLOCKED"));
await check("reservation RPC carries 76 micro-USD, remains review-only", async () => {
 let calls=0;
 const r=await reserve(async(_n,a)=>{calls++;assert.equal(a.p_cost_upper_bound_micro_usd,76);return {data:"RESERVED",error:null};},request);
 assert.equal(calls,1); assert.deepEqual(r,{state:"HELD_REVIEW_ONLY",attemptKey:"op:1",upperBoundMicroUsd:76,dispatchAuthorized:false});
});
const cases=[
 ["exact whole USD",2,2_000_000,2_000_000],
 ["exact decimal micro-USD",0.000075,75,75],
 ["decimal just above boundary",0.00007500000000000001,75,76],
 ["decimal just below boundary",0.0000049999999999999996,4,5],
 ["scientific notation exact",1e-6,1,1],
 ["scientific notation sub-micro",1e-7,0,1],
 ["minimum positive float",Number.MIN_VALUE,0,1],
 ["maximum float",Number.MAX_VALUE,null,null],
 ["ordinary exact decimal",0.1,100_000,100_000],
 ["round-trip sum remains conservative",0.1+0.2,300_000,300_001],
 ["safe large integer below maximum",9007199254.74099,9007199254740990,9007199254740990],
 ["unsafe large integer",9007199254.740992,null,null],
 ["zero",0,0,0],
 ["negative zero",-0,0,0],
 ["negative",-1,null,null],
 ["null",null,null,null],
 ["NaN",NaN,null,null],
 ["infinity",Infinity,null,null],
 ["wrong type string","0.01",null,null],
 ["wrong type undefined",undefined,null,null],
];
for(const [name,value,down,up] of cases) await check(name,()=>{assert.equal(round(value,"down"),down);assert.equal(round(value,"up"),up);});
await check("unknown rounding mode rejected",()=>assert.equal(round(1,"nearest"),null));
await check("sub-micro cap denied before RPC",async()=>assert.equal(assess({...base,hardCapUsd:1e-7,estimatedDispatchCostUsd:1e-7}).state,"BLOCKED"));
await check("invalid reserve never calls RPC",async()=>{
 let called=false; const r=await reserve(async()=>{called=true;throw Error("unexpected")},{...request,upperBoundCostUsd:Number.MAX_VALUE});
 assert.equal(called,false);assert.equal(r.state,"BLOCKED");assert.equal(r.dispatchAuthorized,false);
});
// Independent decimal oracle uses BigInt quotient/remainder rather than the
// candidate's string truncation. Test bounded, deterministic float inputs.
await check("20,000 deterministic boundary comparisons against BigInt oracle",()=>{
 const buf=new DataView(new ArrayBuffer(8));
 const oracle=(value,up)=>{const [mant,exp="0"]=String(value).split("e");const [i,f=""]=mant.split(".");const n=BigInt(i+f),s=6+Number(exp)-f.length;
  const div=s<0?10n**BigInt(-s):1n;const scaled=s>=0?n*10n**BigInt(s):n;
  const out=scaled/div+(up&&scaled%div!==0n?1n:0n);return out>BigInt(Number.MAX_SAFE_INTEGER)?null:Number(out);};
 for(let n=1;n<=10_000;n++) { const v=n/1_000_000;buf.setFloat64(0,v);const bits=buf.getBigUint64(0);for(const delta of [-1n,1n]){buf.setBigUint64(0,bits+delta);const x=buf.getFloat64(0);assert.equal(round(x,"down"),oracle(x,false));assert.equal(round(x,"up"),oracle(x,true));} }
});
console.log(`M31_BETA_MICRO_USD_BOUNDARIES=${checks}/${checks} PASS`);
console.log("NO_LIVE_RPC_NO_PROVIDER_DISPATCH; OFFLINE_REVIEW_ONLY");
