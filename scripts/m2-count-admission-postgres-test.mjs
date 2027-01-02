// Invoked by the disposable PostgreSQL test. All provider transport is local and mocked.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";
import {
  CREATOR_RESPONSES_API_PROFILE, createCreatorInputCountingRequest,
  createCreatorResponsesInputCertifier, creatorResponsesSha256,
} from "../lib/creator/creatorScriptBuildInputCertification.ts";
import { quoteCreatorResponsesMicroUsd } from "../lib/creator/creatorScriptBuildOpenAIBudget.ts";
import { CREATOR_OPENAI_RESPONSES_PRICE_VERSION } from "../lib/economics/pricingCatalog.ts";

const socket = process.env.VELTO_TEST_PG_SOCKET;
assert.match(socket ?? "", /^\/(?:private\/)?tmp\/velto-m2-pg-[^/]+\/socket$/);
assert.equal(process.env.VELTO_TEST_PG_PORT, "55483");
const psql = join(process.env.VELTO_PG_BIN, "psql");
const [pilot, race, uncertain, databaseFailure, ownerRaceA, ownerRaceB, expiring] = JSON.parse(process.env.VELTO_TEST_COUNT_BUILDS);
const scope = { ownerId: process.env.VELTO_TEST_COUNT_OWNER, projectId: process.env.VELTO_TEST_COUNT_PROJECT };
const partition = "creator_script_build_grounding_partition";
const coverage = "creator_script_build_grounding_coverage";
const generation = "creator_script_build_script_generation";
const limits = { [partition]: 4096, [coverage]: 12288, [generation]: 8192 };
const run = promisify(execFile);
const jiti = createJiti(import.meta.url, { fsCache: false, alias: { "@": process.cwd(),
  "server-only": join(process.cwd(), "lib/creator/projectState.ts") } });
const { creatorScriptCountLedger, creatorScriptBudgetLedger } =
  await jiti.import("../lib/creator/creatorScriptBuildBudgetRepository.server.ts");

async function sql(statement) {
  const { stdout } = await run(psql, ["-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-h", socket,
    "-p", "55483", "-U", "velto_test", "-d", "postgres", "-c", statement]);
  return stdout.trim();
}

function adapter({ hold = false, loseReceipt = false } = {}) {
  return async (name, { p }) => {
    assert.match(name, /^velto_script_budget_(?:count_admit|count_certify|reserve|reconcile)_v1$/);
    assert(!("body" in p));
    const arg = "'" + JSON.stringify(p).replaceAll("'", "''") + "'::jsonb";
    const wait = hold && name.includes("count_admit") ? "SELECT pg_sleep(0.2);" : "";
    const output = await sql(`BEGIN; SET LOCAL ROLE service_role; SELECT public.${name}(${arg}); ${wait} COMMIT;`);
    if (loseReceipt && name.includes("count_admit")) return { data: null, error: { code: "RECEIPT_LOST" } };
    return { data: output === "t" ? true : output === "f" ? false : output ? JSON.parse(output) : null, error: null };
  };
}

function request(buildId, operationType, logicalOperationId, marker = logicalOperationId) {
  const model = operationType === generation ? "gpt-6.1-sol" : "gpt-6-luna";
  const body = JSON.stringify({ model, input: [
    { type: "message", role: "system", content: "Synthetic test scope." },
    { type: "message", role: "user", content: marker },
  ], text: { format: { type: "json_schema", name: "proof", strict: true, schema: { type: "object" } } },
  truncation: "disabled", service_tier: "default", store: false, max_output_tokens: limits[operationType] });
  return { ...scope, buildId, operationType, logicalOperationId, model, body,
    apiProfile: CREATOR_RESPONSES_API_PROFILE, requestSha256: creatorResponsesSha256(body) };
}

let emitted = 0;
const transport = async (body, options) => {
  emitted++;
  assert.equal(options.maxRetries, 0);
  assert.equal(options.fetchOptions.redirect, "error");
  assert(options.timeout > 0 && options.timeout <= 60_000);
  const hash = creatorResponsesSha256(JSON.stringify(body));
  // A separate session observes the committed claim before the mocked provider receives bytes.
  assert.equal(await sql(`SELECT count(*) FROM velto_script_budget.count_attempts WHERE count_request_sha256='${hash}';`), "1");
  return { object: "response.input_tokens", input_tokens: 12 };
};
const certifier = createCreatorResponsesInputCertifier(creatorScriptCountLedger(adapter()), transport);
const deny = /ADMISSION_(?:UNCONFIRMED|RPC_FAILED)/;
const lost = request(databaseFailure, partition, "lost-claim");
if (process.argv[2] === "--replay") {
  await assert.rejects(certifier(lost), deny);
  assert.equal(emitted, 0);
  console.log("PASS replay on a fresh Node process denies dispatch");
  process.exit(0);
}

// Start the short scope before slower cases. Simulate a response after the database deadline,
// while the certificate client's clock still appears to be within its window.
const expRequest = request(expiring, partition, "expiry");
const expiryAdapter = adapter();
let expiryReceipt;
const expiringCount = createCreatorResponsesInputCertifier(creatorScriptCountLedger(async (name, args) => {
  const result = await expiryAdapter(name, args);
  if (name.includes("count_admit")) expiryReceipt = result.data;
  return result;
}), async (body, options) => {
  const result = await transport(body, options);
  await delay(Math.max(0, expiryReceipt.expiresAtMs - Date.now() + 100));
  return result;
}, () => expiryReceipt?.issuedAtMs ?? Date.now(), () => 0);
const expiredCheck = assert.rejects(expiringCount(expRequest), /CERTIFICATION_UNCONFIRMED/);

const first = request(pilot, partition, "partition");
const firstCertificate = await certifier(first);
for (const replay of [first, request(pilot, partition, "partition", "different-body"),
  request(pilot, partition, "different-logical", "partition"), request(pilot, partition, "another-partition")]) {
  const before = emitted;
  await assert.rejects(certifier(replay), deny);
  assert.equal(emitted, before);
}
const second = request(pilot, coverage, "coverage");
const third = request(pilot, generation, "generation");
const secondCertificate = await certifier(second);
await certifier(third);
await assert.rejects(certifier(request(pilot, coverage, "fourth")), deny);
assert.equal(await sql(`SELECT count(*) FROM velto_script_budget.count_attempts WHERE build_id='${pilot}';`), "3");
console.log("PASS three distinct claims, operation slots, duplicate/conflicting identities and fourth request denial");

const ledger = creatorScriptBudgetLedger(adapter());
function paid(input, certificate) {
  const outputBound = limits[input.operationType];
  return { ...scope, buildId: input.buildId, provider: "openai", model: input.model,
    logicalOperationId: input.logicalOperationId, operationType: input.operationType,
    attemptKey: "creator-script-build:openai:" + input.requestSha256,
    requestSha256: input.requestSha256, pricingVersion: CREATOR_OPENAI_RESPONSES_PRICE_VERSION, outputBound,
    certificate, reservedMicroUsd: quoteCreatorResponsesMicroUsd(input.model, certificate.tokens, outputBound) };
}
assert.equal(await ledger.reserve(paid(first, { ...firstCertificate, countAttemptId: secondCertificate.countAttemptId })), null);
assert.equal(await ledger.reserve(paid(first, { ...firstCertificate, countRequestSha256: "0".repeat(64) })), null);
assert.equal(await ledger.reserve(paid(first, { ...firstCertificate, tokens: 13 })), null);
const firstPaid = paid(first, firstCertificate);
const held = await ledger.reserve(firstPaid);
assert(held);
assert.equal(await ledger.reserve(firstPaid), null);
assert.equal(await ledger.reserve(paid(second, secondCertificate)), null);
await ledger.reconcile({ ...firstPaid, reservationId: held.reservationId, state: "settled", providerRequestId: "offline",
  billedMicroUsd: 1, cost: { providerCostUsd: 0.00000012 }, inputTokens: 12, outputTokens: 0,
  reasoningTokens: 0, cachedInputTokens: 0, cacheWrite30mTokens: 0, cacheWrite12hTokens: 0 });
assert.equal(await ledger.reserve(paid(second, secondCertificate)), null);
console.log("PASS independently enforced paid cap, recorded certificate binding and settlement");

const racing = createCreatorResponsesInputCertifier(creatorScriptCountLedger(adapter({ hold: true })), transport);
const results = await Promise.allSettled([racing(request(race, partition, "race-a")), racing(request(race, coverage, "race-b"))]);
assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
assert.equal(await sql(`SELECT count(*) FROM velto_script_budget.count_attempts WHERE build_id='${race}';`), "1");

const ambiguous = request(uncertain, partition, "send-unknown");
let uncertainDispatches = 0;
const interrupted = createCreatorResponsesInputCertifier(creatorScriptCountLedger(adapter()), async () => {
  uncertainDispatches++;
  throw new Error("provider response interrupted");
});
await assert.rejects(interrupted(ambiguous), error =>
  error.message === "CREATOR_RESPONSES_COUNT_INVALID_OR_EXPIRED" &&
  error.diagnostics.countPhase === "PROVIDER_COUNT_ERROR");
await assert.rejects(interrupted(ambiguous), deny);
await assert.rejects(certifier(request(uncertain, coverage, "other")), deny);
assert.equal(uncertainDispatches, 1);
assert.equal(await sql(`SELECT count(*) FROM velto_script_budget.count_attempts WHERE build_id='${uncertain}' AND certified_input_tokens IS NULL;`), "1");
console.log("PASS build-cap race and ambiguous transport permanently consume the allowances");

const dbError = createCreatorResponsesInputCertifier(creatorScriptCountLedger(async () => {
  await sql("SELECT 1/0;");
  assert.fail("Expected real database error");
}), () => assert.fail("Database failure reached provider transport"));
await assert.rejects(dbError(lost), error =>
  error.message === "CREATOR_RESPONSES_COUNT_ADMISSION_UNCONFIRMED" &&
  error.diagnostics.countPhase === "ADMISSION_RPC_OR_RECEIPT_ERROR");
const lostClaim = createCreatorResponsesInputCertifier(creatorScriptCountLedger(adapter({ loseReceipt: true })),
  () => assert.fail("Lost admission reached provider transport"));
await assert.rejects(lostClaim(lost), deny);
const child = await run(process.execPath, ["--experimental-strip-types", process.argv[1], "--replay"]);
process.stdout.write(child.stdout);
const beforeWrongScope = emitted;
await assert.rejects(certifier({ ...lost, ownerId: "00000000-0000-0000-0000-000000000000" }), deny);
await assert.rejects(certifier({ ...lost, projectId: "00000000-0000-0000-0000-000000000000" }), deny);
await assert.rejects(certifier({ ...lost, operationType: generation }), deny);
assert.equal(emitted, beforeWrongScope);
console.log("PASS PostgreSQL failure, lost committed admission and wrong owner/project/model never dispatch");

await expiredCheck;
await assert.rejects(certifier(expRequest), deny);
await assert.rejects(certifier(request(expiring, coverage, "expiry-next")), deny);
assert.equal(await sql(`SELECT count(*) FROM velto_script_budget.count_attempts WHERE build_id='${expiring}' AND certified_input_tokens IS NULL;`), "1");
console.log("PASS actual database expiry blocks certificate issuance and further attempts");

const owner = await Promise.allSettled([racing(request(ownerRaceA, partition, "owner-a")),
  racing(request(ownerRaceB, partition, "owner-b"))]);
assert.equal(owner.filter(result => result.status === "fulfilled").length, 1);
assert.equal(await sql(`SELECT count(*) FROM velto_script_budget.count_attempts WHERE owner_user_id='${scope.ownerId}';`), "8");
assert.equal(emitted + uncertainDispatches, 7);
console.log("PASS owner-period cap across concurrent builds (8 durable claims, 7 mocked sends)");
