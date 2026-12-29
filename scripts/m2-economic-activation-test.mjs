import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { join } from "node:path";
import {
  CREATOR_RESPONSES_API_PROFILE, createCreatorResponsesInputCertifier, creatorResponsesSha256,
} from "../lib/creator/creatorScriptBuildInputCertification.ts";
import { executeBudgetedCreatorScriptBuildResponse, quoteCreatorResponsesMicroUsd } from "../lib/creator/creatorScriptBuildOpenAIBudget.ts";
import { createBudgetedCreatorExaProvider, CREATOR_EXA_SEARCH_TARIFF } from "../lib/creator/creatorScriptBuildExaBudget.ts";
import { adaptExaSearchResponse } from "../lib/providers/research/exaAdapter.ts";
import { executeResearchOrchestration } from "../lib/research/orchestratedResearch.ts";
import { budgetFixture, responseFixture, LUNA, SOL } from "./test-support/creator-script-responses-budget.mjs";

const ownerId = "a1000000-0000-4000-8000-000000000001";
const projectId = "b1000000-0000-4000-8000-000000000001";
const buildId = "c1000000-0000-4000-8000-000000000001";
const scope = { ownerId, projectId, buildId };
const operations = ["editorial_proposal","claim_origin_adjudication","grounding_partition",
  "grounding_coverage","primary_coverage_selection"].map(operation => "creator_script_build_" + operation);
const base = { ...scope, logicalOperationId: "fixture", operationType: operations[0],
  system: "Keep the complete original scientific qualifications.", schemaName: "proof", temperature: 0,
  user: { evidence: "Projected only under full compliance. Figure excludes HFC‑23." },
  schema: { type: "object", properties: { proof: { type: "string" } }, required: ["proof"], additionalProperties: false } };
const limits = Object.fromEntries(operations.map(op => [op, { model: LUNA, maxInputTokens: 100_000, maxOutputTokens: 4_096 }]));
const genesis = (options = {}) => budgetFixture({ ...scope, limits, ...options });
const rejectReason = code => error => error.code === "CREATOR_SCRIPT_BUILD_" + code;
const noSend = async () => assert.fail("Unexpected provider dispatch");
const countLedger = {
  admit: async input => {
    assert.equal(input.ownerId, ownerId);
    assert.equal(input.projectId, projectId);
    assert.equal(input.buildId, buildId);
    assert(!("body" in input));
    const now = Date.now();
    return { countAttemptId: "fixture:" + input.logicalOperationId, issuedAtMs: now, expiresAtMs: now + 60_000 };
  },
  certify: async input => input.countAttemptId === "fixture:" + input.logicalOperationId,
};


test("all editorial operations send Luna low reasoning with no prohibited sampling fields", async () => {
  const { budget, ledger } = genesis();
  const observed = new Map();
  const count = createCreatorResponsesInputCertifier(countLedger, async (input, options) => {
    assert.equal(options.maxRetries, 0);
    assert.equal(input.model, LUNA);
    assert.equal(input.truncation, "disabled");
    assert.deepEqual(input.reasoning, { effort: "low" });
    assert.deepEqual(input.input.map(message => message.role), ["system", "user"]);
    assert.equal(input.input[1].content, JSON.stringify(base.user));
    assert.deepEqual(input.text.format.schema, base.schema);
    assert(!("temperature" in input));
    assert(!("max_output_tokens" in input));
    assert(!("store" in input));
    observed.set(creatorResponsesSha256(JSON.stringify(input)), input);
    return { object: "response.input_tokens", input_tokens: 55_000 };
  });
  for (const operationType of operations) {
    const response = await executeBudgetedCreatorScriptBuildResponse(
      { ...base, logicalOperationId: operationType, operationType },
      { ...budget, editorialModel: LUNA, certifyInputUpperBound: count }, async (body, options) => {
        assert.equal(options.maxRetries, 0);
        assert.equal(body.model, LUNA);
        assert.deepEqual(body.reasoning, { effort: "low" });
        assert.equal(body.store, false);
        assert.equal(body.service_tier, "default");
        assert.equal(body.max_output_tokens, 4_096);
        assert(!("temperature" in body));
        assert(!("top_p" in body));
        return responseFixture(body, { proof: "exact" });
      });
    assert.deepEqual(response.parsed, { proof: "exact" });
  }
  assert.equal(ledger.size, operations.length);
  assert([...ledger.values()].every(record => observed.has(record.certificate.countRequestSha256)));
});

test("tighter upper bound uses exact Luna and Sol price tiers and rounds up", () => {
  assert.equal(quoteCreatorResponsesMicroUsd(LUNA, 1, 1), 1);
  assert.equal(quoteCreatorResponsesMicroUsd(LUNA, 272_000, 4_096), 70_048);
  assert.equal(quoteCreatorResponsesMicroUsd(LUNA, 272_001, 4_096), 139_073);
  assert.equal(quoteCreatorResponsesMicroUsd(SOL, 272_000, 8_192), 1_441_920);
  assert.equal(quoteCreatorResponsesMicroUsd(SOL, 272_001, 8_192), 2_842_890);
  assert.throws(() => quoteCreatorResponsesMicroUsd(SOL, 1_050_000, 8_192), rejectReason("OPERATION_TOKEN_LIMITS_UNVERIFIED"));
});

test("a count cannot certify another request, API profile, model, clock window, or tariff", async () => {
  const input = { ...base, model: LUNA };
  for (const wrong of [
    () => ({ countRequestSha256: "wrong" }), () => ({ model: SOL }),
    () => ({ apiProfile: "unknown" }), () => ({ issuedAtMs: Date.now() + 1000 }),
    () => ({ expiresAtMs: Date.now() - 1000 }), () => ({ expiresAtMs: Date.now() + 120_000 }),
  ]) {
    const { budget, ledger } = genesis({ certify: wrong });
    await assert.rejects(executeBudgetedCreatorScriptBuildResponse(input,budget,noSend),rejectReason("INPUT_TOKEN_BOUND_UNVERIFIED"));
    assert.equal(ledger.size,0);
  }
  const { budget } = genesis();
  await assert.rejects(executeBudgetedCreatorScriptBuildResponse(input,{ ...budget, tariff: "changed" },noSend),rejectReason("BUDGET_SCOPE_UNVERIFIED"));
});

test("count endpoint response and exact count mapping fail closed on mismatch", async () => {
  const count = createCreatorResponsesInputCertifier(countLedger, async () => ({ object: "response.input_tokens", input_tokens: 0 }));
  const { budget, ledger } = genesis();
  await assert.rejects(executeBudgetedCreatorScriptBuildResponse({ ...base, model: LUNA },
    { ...budget, certifyInputUpperBound: count }, noSend), rejectReason("INPUT_TOKEN_BOUND_UNVERIFIED"));
  await assert.rejects(count({ body: "{}", requestSha256: "unbound", model: LUNA, apiProfile: CREATOR_RESPONSES_API_PROFILE }),
    /IDENTITY_INVALID/);
  const body = '{ "model": "gpt-6-luna", "tools": [{"type":"web_search"}] }';
  await assert.rejects(count({ body, requestSha256: creatorResponsesSha256(body), model: LUNA, apiProfile: CREATOR_RESPONSES_API_PROFILE }),
    /CONFIGURATION_UNSUPPORTED/);
  assert.equal(ledger.size,0);
});

test("tighter admission rejects unexpected usage and stopped-before-send expiry", async () => {
  const input = { ...base, model: LUNA };
  const { budget, ledger } = genesis({ certify: () => ({ tokens: 15_000 }) });
  await assert.rejects(executeBudgetedCreatorScriptBuildResponse(input,budget,async body =>
    responseFixture(body,{}, { usage:{input_tokens:15_001,output_tokens:8,total_tokens:15_009,
      input_tokens_details:{cached_tokens:0,cache_write_tokens:0},output_tokens_details:{reasoning_tokens:0}} })),
  rejectReason("PROVIDER_USAGE_UNRESOLVED"));
  assert.equal([...ledger.values()][0].settlement.state,"unresolved");
  const later = { ...budget, reserve: async attempt => ({
    ...(await budget.reserve(attempt)), dispatchBeforeMs: Date.now() - 1000,
  }) };
  await assert.rejects(executeBudgetedCreatorScriptBuildResponse({ ...input, logicalOperationId:"next" },later,noSend),
    rejectReason("INPUT_TOKEN_BOUND_EXPIRED_AFTER_RESERVATION"));
});

test("every Exa lane is reserved and reconciled before the next lane; budget exhaustion prevents another send", async () => {
  const { budget, ledger } = genesis({ ceiling: 23_999 });
  let dispatched = 0;
  const research = { ...budget, tariff: CREATOR_EXA_SEARCH_TARIFF };
  const provider = createBudgetedCreatorExaProvider({
    search: async () => {
      assert.equal(ledger.size,1);
      dispatched++;
      return { sources:[],providerRequestId:"exa-offline",providerCostUsd:0.007 };
    },
  }, research, "creator_script_build_research", "run");
  const input = { query:"frozen fixture subject",category:"web",maxResults:10 };
  const plan = { subject:"fixture",lanes:[1,2].map(i => ({ laneId:"lane"+i,purpose:"baseline",required:false,input })) };
  await assert.rejects(executeResearchOrchestration({ plan,provider,requireConfirmedProviderOutcome:true }), /EXA_BUDGET_RESERVATION_DENIED/);
  assert.equal(dispatched,1);
  assert.equal([...ledger.values()][0].settlement.billedMicroUsd,7000);
});

test("Exa missing usage holds full exposure; null never normalizes to free", async () => {
  assert.equal(adaptExaSearchResponse({results:[],costDollars:{total:null}},"web").providerCostUsd,null);
  const { budget, ledger } = genesis();
  const provider = createBudgetedCreatorExaProvider({
    search: async () => ({ sources:[],providerRequestId:"exa-missing-usage",providerCostUsd:null }),
  }, { ...budget,tariff:CREATOR_EXA_SEARCH_TARIFF }, "creator_script_build_primary_acquisition", "primary");
  await assert.rejects(provider.search({ query:"source",category:"academic" }), /EXA_USAGE_UNRESOLVED/);
  assert.equal([...ledger.values()][0].settlement.state,"unresolved");
  assert.equal([...ledger.values()][0].reservedMicroUsd,17000);
});

test("production database adapter uses only exact RPC receipts and refuses failed writes", async () => {
  const jiti = createJiti(import.meta.url,{ fsCache:false,alias:{ "@":process.cwd(),
    "server-only":join(process.cwd(),"lib/creator/projectState.ts") } });
  const { creatorScriptBudgetLedger, loadCreatorScriptBuildBudgets } =
    await jiti.import("../lib/creator/creatorScriptBuildBudgetRepository.server.ts");
  assert.deepEqual(await loadCreatorScriptBuildBudgets(scope),{});
  const calls = [];
  const ledger = creatorScriptBudgetLedger((name,args) => {
    calls.push({name,args});
    return Promise.resolve(name.endsWith("reserve_v1")
      ? { data:{attemptKey:"attempt",reservationId:buildId,dispatchBeforeMs:Date.now()+10000},error:null }
      : {data:false,error:null});
  });
  const receipt = await ledger.reserve({ attemptKey:"attempt" });
  assert.equal(receipt.reservationId,buildId);
  await assert.rejects(ledger.reconcile({ ...scope,attemptKey:"attempt",requestSha256:"request",
    reservationId:buildId,state:"unresolved",providerRequestId:null,reason:"DISPATCH_OUTCOME_UNKNOWN" }), /SETTLEMENT_RPC_UNCONFIRMED/);
  assert.equal(calls[1].args.p.settlement.state,"unresolved");
  assert.equal(calls[1].args.p.reservationId,buildId);
});
