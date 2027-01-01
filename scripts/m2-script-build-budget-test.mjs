import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { executeBudgetedCreatorScriptBuildResponse as execute } from "../lib/creator/creatorScriptBuildOpenAIBudget.ts";
import { budgetFixture, responseFixture, LUNA, MINI, SOL } from "./test-support/creator-script-responses-budget.mjs";

const op = "creator_script_build_grounding_coverage";
const repair = "creator_script_build_script_repair";
const base = Object.freeze({
  ownerId: "owner", projectId: "project", operationType: op, logicalOperationId: "coverage:1",
  model: MINI, system: "Keep qualifications and cite complete evidence.",
  user: Object.freeze({ evidence: "A measured result under a full-compliance scenario. Only this premise is supported." }),
  schemaName: "coverage", schema: { type: "object", additionalProperties: false },
});
const config = (rest = {}) => budgetFixture({ ...base, limits: {
  [op]: { model: MINI, maxInputTokens: 1_047_556, maxOutputTokens: 20 },
}, ...rest });
const fail = reason => error => error.code === "CREATOR_SCRIPT_BUILD_" + reason;
const forbidden = async () => { assert.fail("No transport authorized"); };

test("Luna proposal rejects incompatible options before counting or reserving and respects the ceiling", async () => {
  const operationType = "creator_script_build_editorial_proposal";
  const proposal = { ...base, operationType, model: LUNA, temperature: 0 };
  const { budget, ledger } = config({
    limits: { [operationType]: { model: LUNA, maxInputTokens: 96_000, maxOutputTokens: 20 } },
    ceiling: 14, // 20 certified input tokens at the maximum cache-write rate + 20 output tokens costs 15 microUSD.
  });
  const certify = budget.certifyInputUpperBound;
  let counts = 0;
  budget.certifyInputUpperBound = (...args) => { counts++; return certify(...args); };
  for (const options of [{ temperature: 0.2 }, { reasoningEffort: "medium" }]) {
    await assert.rejects(execute({ ...proposal, ...options }, budget, forbidden), fail("MODEL_REQUEST_OPTIONS_INCOMPATIBLE"));
  }
  assert.equal(counts, 0);
  await assert.rejects(execute(proposal, budget, forbidden), fail("BUDGET_RESERVATION_DENIED"));
  assert.equal(counts, 1);
  assert.equal(ledger.size, 0);
});
const amount = usage => ({ input_tokens: usage.input, output_tokens: usage.output,
  total_tokens: usage.input + usage.output,
  input_tokens_details: { cached_tokens: usage.cached ?? 0, cache_write_tokens: usage.writes ?? 0,
    ...(usage.split ? { cache_write_tokens_details: usage.split } : {}) },
  output_tokens_details: { reasoning_tokens: usage.reasoning ?? 0 } });

test("exact context fit commits evidence and schema bytes before a single capped dispatch", async () => {
  const { ledger, budget } = config({ certify: ({ body, requestSha256 }) => {
    assert.equal(createHash("sha256").update(body).digest("hex"), requestSha256);
    assert.equal(JSON.parse(body).input[1].content, JSON.stringify(base.user));
    assert.deepEqual(JSON.parse(body).text.format.schema, base.schema);
    return { requestSha256, tokens: 1_047_556 };
  } });
  const result = await execute(base, budget, async (body, options) => {
    assert.equal(ledger.size, 1);
    assert.equal(body.max_output_tokens, 20);
    assert.equal(body.truncation, "disabled");
    assert.equal(body.service_tier, "default");
    assert.equal(options.maxRetries, 0);
    assert.equal(JSON.parse(body.input[1].content).evidence, base.user.evidence);
    return responseFixture(body, { covered: true });
  });
  assert.deepEqual(result.parsed, { covered: true });
  const [{ settlement, reservedMicroUsd }] = ledger.values();
  assert(reservedMicroUsd > settlement.billedMicroUsd);
});

test("unknown model, missing budget, context overflow, and oversized output fail before reserve", async () => {
  const { budget, ledger } = config({ certify: ({ requestSha256 }) => ({ requestSha256, tokens: 1_047_557 }) });
  await assert.rejects(execute(base, undefined, forbidden), fail("DURABLE_BUDGET_UNAVAILABLE"));
  await assert.rejects(execute({ ...base, model: "unknown", }, budget, forbidden), fail("MODEL_TARIFF_UNVERIFIED"));
  await assert.rejects(execute(base, budget, forbidden), fail("INPUT_TOKEN_CAPACITY_EXCEEDED"));
  const impossible = config({ limits: { [op]: { model: MINI, maxInputTokens: 20, maxOutputTokens: 32_769 } } });
  await assert.rejects(execute(base, impossible.budget, forbidden), fail("OPERATION_TOKEN_LIMITS_UNVERIFIED"));
  assert.equal(ledger.size, 0);
});

test("large schema or evidence goes through the complete count and is never trimmed", async () => {
  const { budget, ledger } = config({
    limits: { [op]: { model: MINI, maxInputTokens: 120, maxOutputTokens: 20 } },
    certify: ({ body, requestSha256 }) => ({ requestSha256, tokens: body.includes("x".repeat(1000)) ? 121 : 120 }),
  });
  await assert.rejects(execute({ ...base, schema: { ...base.schema, description: "x".repeat(1000) } }, budget, forbidden), fail("INPUT_TOKEN_CAPACITY_EXCEEDED"));
  await assert.rejects(execute({ ...base, user: { evidence: "x".repeat(1000) } }, budget, forbidden), fail("INPUT_TOKEN_CAPACITY_EXCEEDED"));
  const unbound = { ...budget, certifyInputUpperBound: () => ({ requestSha256: "unbound", tokens: 10 }) };
  await assert.rejects(execute(base, unbound, forbidden), fail("INPUT_TOKEN_BOUND_UNVERIFIED"));
  assert.equal(ledger.size, 0);
});

for (const [input, expected] of [[272_000, 0.54445], [272_001, 1.088404]]) {
  test(`Sol tariff and cache/reasoning settlement at ${input} input tokens`, async () => {
    const { budget, ledger } = config({ limits: { [repair]: { model: SOL, maxInputTokens: 300_000, maxOutputTokens: 200 } },
      certify: ({ requestSha256 }) => ({ requestSha256, tokens: input }) });
    const result = await execute({ ...base, operationType: repair, model: SOL, reasoningEffort: "medium" }, budget, async (body) => {
      assert.equal(body.reasoning.effort, "medium");
      return responseFixture(body, { accepted: true }, { usage: amount({ input, output: 100, reasoning: 70,
        cached: 500, writes: 300, split: { ttl_30m_tokens: 200, ttl_12h_tokens: 100 } }) });
    });
    assert.equal(result.parsed.accepted, true);
    const { settlement } = [...ledger.values()][0];
    assert.equal(settlement.cost.providerCostUsd, expected);
    assert.equal(settlement.reasoningTokens, 70);
  });
}

test("incomplete, refused and malformed messages are rejected after settling reported cost", async () => {
  const states = [
    [{ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }, "PROVIDER_RESPONSE_INCOMPLETE"],
    [{ output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "refusal", refusal: "No." }] }] }, "PROVIDER_RESPONSE_REFUSED_OR_INVALID"],
    [{ output: [], output_text: "{}" }, "PROVIDER_RESPONSE_REFUSED_OR_INVALID"],
  ];
  for (const [response, error] of states) {
    const { budget, ledger } = config();
    await assert.rejects(execute(base, budget, async body => responseFixture(body, { valid: true }, response)), fail(error));
    assert.equal([...ledger.values()][0].settlement.state, "settled");
  }
});

test("missing usage, unexpected rate, malformed breakdown, and reservation write failures keep exposure unresolved", async () => {
  for (const response of [{ usage: null }, { service_tier: "priority" }, { model: "unverified-snapshot" },
    { usage: amount({ input: 12, output: 8, cached: 14 }) },
    { usage: amount({ input: 22, output: 8 }) }, { usage: amount({ input: 12, output: 21 }) }]) {
    const { ledger, budget } = config();
    await assert.rejects(execute(base, budget, async body => responseFixture(body, {}, response)), fail("PROVIDER_USAGE_UNRESOLVED"));
    const [entry] = ledger.values();
    assert.equal(entry.settlement.state, "unresolved");
    assert(entry.reservedMicroUsd > 0);
  }
  const { budget, ledger } = config({ failReconcile: true });
  await assert.rejects(execute(base, budget, async body => responseFixture(body, {})), fail("BUDGET_RECONCILIATION_UNCONFIRMED"));
  assert.equal(ledger.size, 1);
  assert.equal([...ledger.values()][0].settlement, undefined);
});

test("atomic hold disallows concurrent overspend and repeated attempts under a single budget", async () => {
  const { budget, ledger } = config({ ceiling: 40 });
  let complete;
  const pending = new Promise(resolve => { complete = resolve; });
  let began;
  const started = new Promise(resolve => { began = resolve; });
  const first = execute(base, budget, async body => { began(body); return pending; });
  const body = await started;
  await assert.rejects(execute(base, budget, forbidden), fail("BUDGET_RESERVATION_DENIED"));
  await assert.rejects(execute({ ...base, logicalOperationId: "coverage:2" }, budget, forbidden), fail("BUDGET_RESERVATION_DENIED"));
  complete(responseFixture(body, {}));
  await first;
  assert.equal(ledger.size, 1);
  await assert.rejects(execute({ ...base, user: { different: true } }, budget, forbidden), fail("BUDGET_RESERVATION_DENIED"));
});

test("ambiguous send receives no retry and leaves funds committed against later repair attempts", async () => {
  const { budget, ledger } = config({ ceiling: 40, limits: {
    [repair]: { model: MINI, maxInputTokens: 120, maxOutputTokens: 20 },
  } });
  const request = { ...base, operationType: repair, logicalOperationId: "repair-target:1" };
  let sent = 0;
  await assert.rejects(execute(request, budget, async () => {
    sent++;
    throw new Error("timeout after transport");
  }), error => fail("PROVIDER_DISPATCH_UNRESOLVED")(error) && error.uncertain);
  assert.equal(sent, 1);
  assert.equal([...ledger.values()][0].settlement.state, "unresolved");
  await assert.rejects(execute(request, budget, forbidden), fail("BUDGET_RESERVATION_DENIED"));
  await assert.rejects(execute({ ...request, logicalOperationId: "repair-target:2" }, budget, forbidden), fail("BUDGET_RESERVATION_DENIED"));
});


test("count diagnostics retain fail-closed phase and sanitized status without paid reservation", async () => {
  const {CreatorResponsesCountError}=await import("../lib/creator/creatorScriptBuildInputCertification.ts");
  const {budget,ledger}=config();
  for (const [phase,details] of [["ADMISSION_FUTURE_CLOCK",{clockDeltaMs:131}],["PROVIDER_COUNT_ERROR",{providerHttpStatus:429,providerCode:"rate_limit_exceeded"}],["CERTIFICATION_DENIED",{}]]) {
    budget.certifyInputUpperBound=async()=>{throw new CreatorResponsesCountError("COUNT_FAILED",phase,details)};
    await assert.rejects(execute(base,budget,forbidden),e=>e.code==="CREATOR_SCRIPT_BUILD_INPUT_TOKEN_BOUND_UNVERIFIED"&&e.uncertain===false&&e.diagnostics.countPhase===phase&&Object.entries(details).every(([k,v])=>e.diagnostics[k]===v));
    assert.equal(ledger.size,0);
  }
});

async function directCountFixture() {
  const m=await import("../lib/creator/creatorScriptBuildInputCertification.ts");
  const body=JSON.stringify({model:LUNA,input:[{type:"message",role:"system",content:"Return JSON."},{type:"message",role:"user",content:"Synthetic."}],text:{format:{type:"json_schema",name:"diagnostic",strict:true,schema:{type:"object",properties:{ok:{type:"boolean"}},required:["ok"],additionalProperties:false}}},truncation:"disabled",service_tier:"default",store:false,max_output_tokens:64,reasoning:{effort:"low"}});
  const input={ownerId:"owner",projectId:"project",buildId:"build",operationType:op,logicalOperationId:"clock",model:LUNA,body,requestSha256:m.creatorResponsesSha256(body),apiProfile:m.CREATOR_RESPONSES_API_PROFILE};
  return {m,input};
}
test("clock catch-up is single-use and charges elapsed time without extending expiry", async()=>{
  const {m,input}=await directCountFixture();
  const base=1800000000000;
  for(const [lead,wallAdvance,timerAdvance,ttl,pass] of [
    [0,0,0,60000,true],[272,272,272,60000,true],[501,501,501,60000,false],
    [272,0,272,60000,false],[272,-20,272,60000,false],
    [272,272,501,60000,false],[272,272,272,272,false],[-60000,0,0,60000,false],
  ]){
    let wall=base,mono=0,admissions=0,calls=0,certifies=0,waits=0;
    const receipt={countAttemptId:"test",issuedAtMs:base+lead,expiresAtMs:base+lead+ttl};
    const ledger={admit:async()=>{admissions++;return receipt},certify:async()=>{certifies++;return true}};
    const count=async(_body,options)=>{
      calls++;assert.equal(options.maxRetries,0);assert.equal(options.timeout,ttl-mono-1);
      assert.ok(wall>=receipt.issuedAtMs);return {object:"response.input_tokens",input_tokens:28146};
    };
    const run=m.createCreatorResponsesInputCertifier(ledger,count,()=>wall,()=>mono,async ms=>{
      waits++;assert.equal(ms,lead);wall+=wallAdvance;mono+=timerAdvance;
    });
    if(pass){const out=await run(input);assert.equal(out.tokens,28146);assert.equal(out.expiresAtMs,receipt.expiresAtMs);}
    else await assert.rejects(run(input),/CREATOR_RESPONSES_COUNT_ADMISSION_UNCONFIRMED/);
    assert.equal(admissions,1);
    assert.equal(waits,Number(lead>0&&lead<=500&&lead<ttl-1));
    assert.equal(calls,Number(pass));assert.equal(certifies,Number(pass));
  }
});
test("elapsed reservation time blocks dispatch even while wall time looks valid", async t=>{
  const {budget,ledger}=config();
  let elapsed=0;
  t.mock.method(performance,"now",()=>elapsed);
  const reserve=budget.reserve;
  budget.reserve=async input=>{
    const held=await reserve(input);
    elapsed=60_000;
    return held;
  };
  await assert.rejects(execute(base,budget,forbidden),fail("INPUT_TOKEN_BOUND_EXPIRED_AFTER_RESERVATION"));
  assert.equal(ledger.size,1);
  assert.equal([...ledger.values()][0].settlement.reason,"CERTIFICATE_EXPIRED_BEFORE_SEND");
});
test("network entry rechecks deadlines after SDK preparation and admits only one dispatch", async t=>{
  const start=1_800_000_000_000;
  let wall=start,mono=0;
  t.mock.method(Date,"now",()=>wall);
  t.mock.method(performance,"now",()=>mono);
  for(const [scenario,wallDelta,monoDelta,code] of [
    ["one ms before",999,20,null],["exact",1000,20,"INPUT_TOKEN_BOUND_EXPIRED_AFTER_RESERVATION"],
    ["after",1001,20,"INPUT_TOKEN_BOUND_EXPIRED_AFTER_RESERVATION"],
    ["monotonic deadline",20,999,"INPUT_TOKEN_BOUND_EXPIRED_AFTER_RESERVATION"],
    ["clock rollback",-1,20,"INPUT_TOKEN_BOUND_EXPIRED_AFTER_RESERVATION"],
    ["certificate expiry",1000,20,"INPUT_TOKEN_BOUND_EXPIRED_AFTER_RESERVATION"],
  ]){
    wall=start;mono=0;
    const {budget,ledger}=config({certify:async()=>scenario==="certificate expiry"?{expiresAtMs:start+1000}:{}});
    const reserve=budget.reserve;
    budget.reserve=async input=>({...await reserve(input),dispatchBeforeMs:start+(scenario==="certificate expiry"?2000:1000)});
    let dispatched=0;
    const outcome=execute(base,budget,async(body,options,enter)=>{
      assert.equal(options.maxRetries,0);
      await Promise.resolve();
      wall+=wallDelta;mono+=monoDelta;
      enter();dispatched++;
      assert.throws(enter,/DUPLICATE_PROVIDER_DISPATCH/);
      return responseFixture(body,{});
    });
    if(code){
      await assert.rejects(outcome,fail(code),scenario);
      assert.equal([...ledger.values()][0].settlement.reason,"CERTIFICATE_EXPIRED_BEFORE_SEND");
    }else await outcome;
    assert.equal(dispatched,Number(!code),scenario);
  }
});
test("provider error, invalid response and denied certification stay distinct and sanitized",async()=>{
  const {m,input}=await directCountFixture();
  const now=1800000000000;
  const receipt={countAttemptId:"test",issuedAtMs:now-50,expiresAtMs:now+59950};
  let certifies=0;
  const ledger={admit:async()=>receipt,certify:async()=>{certifies++;return false}};
  const fail=async(count,phase)=>assert.rejects(m.createCreatorResponsesInputCertifier(ledger,count,()=>now)(input),e=>e.diagnostics.countPhase===phase&&!JSON.stringify(e.diagnostics).includes("sk-secret"));
  await fail(async()=>{throw Object.assign(Error("sk-secret"),{status:429,code:"rate_limit_exceeded"})},"PROVIDER_COUNT_ERROR");
  await fail(async()=>({object:"wrong",input_tokens:1}),"PROVIDER_COUNT_INVALID_RESPONSE");
  assert.equal(certifies,0);
  await fail(async()=>({object:"response.input_tokens",input_tokens:42}),"CERTIFICATION_DENIED");
  assert.equal(certifies,1);
});
