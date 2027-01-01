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
