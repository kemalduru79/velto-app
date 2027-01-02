import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createJiti } from "jiti";
import { createCreatorScript } from "../lib/creator/creatorScript.ts";
import { createCreatorScriptLiveAcceptanceBudget, DEFAULT_CREATOR_SCRIPT_LIVE_ACCEPTANCE_AUTHORIZATION } from "../lib/creator/creatorScriptLiveAcceptanceBudget.ts";

const previousNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "test"; // Mock acceptance callbacks are never registrable in production.

const jiti = createJiti(import.meta.url, { interopDefault: true, alias: { "@": new URL("..", import.meta.url).pathname.replace(/\/$/u, ""), "server-only": new URL("../lib/creator/projectState.ts", import.meta.url).pathname } });
const { acquireOriginalSourceDocument, acquireRequiredOriginalSourceHtmlPassages, prepareRequiredOriginalSources } = await jiti.import("../lib/research/originalSourceAcquisition.server.ts");
const { runCreatorScriptControlledLiveAcceptance, registerCreatorScriptAcceptanceMockProviders } = await jiti.import("../lib/creator/creatorScriptLiveAcceptanceRunner.ts");

assert.throws(() => createCreatorScriptLiveAcceptanceBudget(DEFAULT_CREATOR_SCRIPT_LIVE_ACCEPTANCE_AUTHORIZATION), /LIVE_AUTHORIZATION_REQUIRED/);
assert.throws(() => createCreatorScriptLiveAcceptanceBudget({ ...DEFAULT_CREATOR_SCRIPT_LIVE_ACCEPTANCE_AUTHORIZATION, allowLiveProviders: true, approvedMaxCostUsd: 0 }), /LIVE_AUTHORIZATION_REQUIRED/);
for (const property of ["approvedMaxCostUsd", "approvedMaxExaRequests", "approvedMaxOpenAiRequests", "approvedMaxOutputTokensPerRequest"]) {
  for (const invalid of [Number.NaN, Infinity, -Infinity, undefined]) {
    assert.throws(() => createCreatorScriptLiveAcceptanceBudget({ ...DEFAULT_CREATOR_SCRIPT_LIVE_ACCEPTANCE_AUTHORIZATION, [property]: invalid }), /LIVE_LIMIT_INVALID/, `${property}: ${invalid}`);
  }
}
for (const property of ["approvedMaxExaRequests", "approvedMaxOpenAiRequests", "approvedMaxOutputTokensPerRequest"]) {
  assert.throws(() => createCreatorScriptLiveAcceptanceBudget({ ...DEFAULT_CREATOR_SCRIPT_LIVE_ACCEPTANCE_AUTHORIZATION, [property]: 0.5 }), /LIVE_LIMIT_INVALID/);
}
assert.throws(() => createCreatorScriptLiveAcceptanceBudget({ ...DEFAULT_CREATOR_SCRIPT_LIVE_ACCEPTANCE_AUTHORIZATION, executionKind: "other" }), /LIVE_LIMIT_INVALID/);
assert.throws(() => createCreatorScriptLiveAcceptanceBudget({ ...DEFAULT_CREATOR_SCRIPT_LIVE_ACCEPTANCE_AUTHORIZATION, executionKind: "mock", allowLiveProviders: true }), /LIVE_AUTHORIZATION_REQUIRED/);
const validatedLiveBudget = createCreatorScriptLiveAcceptanceBudget({ executionKind: "live", allowLiveProviders: true, approvedMaxCostUsd: 1, approvedMaxExaRequests: 1, approvedMaxOpenAiRequests: 3, approvedMaxOutputTokensPerRequest: 500 });
assert.throws(() => validatedLiveBudget.reserve("exa", 0, 500), /LIVE_BUDGET_EXHAUSTED/, "Live requests cannot reserve zero cost");
assert.throws(() => validatedLiveBudget.reserve("exa", Number.NaN, 500), /LIVE_BUDGET_EXHAUSTED/);
assert.throws(() => validatedLiveBudget.reserve("exa", Infinity, 500), /LIVE_BUDGET_EXHAUSTED/);
assert.equal(validatedLiveBudget.report().requestCounts.exa, 0);
const boundedBudget = createCreatorScriptLiveAcceptanceBudget({ executionKind: "mock", allowLiveProviders: false, approvedMaxCostUsd: 0.1, approvedMaxExaRequests: 1, approvedMaxOpenAiRequests: 1, approvedMaxOutputTokensPerRequest: 20 });
boundedBudget.reserve("exa", 0.01, 20);
assert.throws(() => boundedBudget.reserve("exa", 0.01, 20), /REQUEST_LIMIT_EXHAUSTED/);
assert.throws(() => boundedBudget.record({ provider: "exa", requestId: "over-token", inputTokens: 1, outputTokens: 21, estimatedCostUsd: 0.01, reportedCostUsd: 0.01 }), /PROVIDER_USAGE_INVALID/);

const passage = "The controlled source reports a bounded association and explicitly does not establish causation.";
const source = { sourceId: "academic:controlled", adapterId: "academic", mediaKind: "paper", externalId: "controlled", title: "Controlled paper", url: "https://research.example.test/paper", publisher: "Research Press", author: "Research Team", publishedAt: "2026-01-01", language: "en", summary: "Discovery only.", thumbnailUrl: null, durationSec: null, metrics: {}, sourceMetadata: { provenanceVerified: true, highlightCount: 1, verifiedPassageAuthority: "exa-source-highlight-v1", verifiedPassage1: passage, verifiedPassage1Digest: createHash("sha256").update(passage).digest("hex"), verifiedPassage1Locator: "exa-highlight:1" } };
const documentText = `Abstract\n${passage}\nLimitations\nThe sample remains narrow.`;
const publicResolve = async () => [{ address: "8.8.8.8", family: 4 }];
const response = (body, options = {}) => ({ status: options.status ?? 200, headers: { "content-type": options.contentType ?? "text/plain; charset=utf-8", location: options.location }, body: Buffer.from(body) });
const rejectsCode = (operation, code) => assert.rejects(operation, (error) => error?.code === code);
const acquired = await acquireOriginalSourceDocument({ source, authority: "original_research", resolve: publicResolve, request: async () => response(documentText), now: () => "2026-10-19T12:00:00.000Z" });
assert.equal(acquired.document.expectedSha256, createHash("sha256").update(documentText).digest("hex"));
assert.equal(acquired.provenance.finalUrl, source.url);
assert.equal(acquired.document.contentType, "text/plain; charset=utf-8");
const htmlBytes = Buffer.from("<p>Unmodified CO<sub>2</sub> HTML bytes &deg;C.</p>");
const acquiredHtml = await acquireOriginalSourceDocument({
  source, authority: "unknown", resolve: publicResolve,
  request: async () => response(htmlBytes, { contentType: "text/html; charset=utf-8" }),
});
assert.equal(acquiredHtml.document.content, htmlBytes.toString("utf8"));
assert.equal(acquiredHtml.document.contentType, acquiredHtml.provenance.contentType);
assert.equal(acquiredHtml.document.expectedSha256, createHash("sha256").update(htmlBytes).digest("hex"));
const htmlBlock = { start: 0, end: htmlBytes.length, unit: "utf16_code_unit" };
const requiredSource = {
  source, authority: "unknown", resolve: publicResolve,
  request: async () => response(htmlBytes, { contentType: "text/html" }),
  expectedDocumentSha256: acquiredHtml.document.expectedSha256, blockLocators: [htmlBlock],
};
const required = await acquireRequiredOriginalSourceHtmlPassages(requiredSource);
assert.deepEqual(required.passages, [{ text: "Unmodified CO₂ HTML bytes °C.", locator: htmlBlock }]);
assert.equal(required.document.authority, "unknown", "exact extraction does not attest editorial authority");
await rejectsCode(() => acquireRequiredOriginalSourceHtmlPassages({ ...requiredSource, expectedDocumentSha256: "0".repeat(64) }), "REQUIRED_SOURCE_DIGEST_MISMATCH");
await rejectsCode(() => acquireRequiredOriginalSourceHtmlPassages({ ...requiredSource, blockLocators: [{ ...htmlBlock, start: 1 }] }), "REQUIRED_SOURCE_BLOCK_NOT_FOUND");
await rejectsCode(() => acquireRequiredOriginalSourceHtmlPassages({ ...requiredSource, blockLocators: [htmlBlock, htmlBlock] }), "REQUIRED_SOURCE_SELECTION_INVALID");
assert.equal(acquired.provenance.transport, "pinned_https");
const alreadyAborted = new AbortController(); alreadyAborted.abort();
let cancelledRequestCount = 0;
await rejectsCode(() => acquireOriginalSourceDocument({ source, authority: "original_research", signal: alreadyAborted.signal,
  resolve: async () => { cancelledRequestCount += 1; return publicResolve(); },
  request: async () => { cancelledRequestCount += 1; return response(documentText); } }), "SOURCE_FETCH_ABORTED");
assert.equal(cancelledRequestCount, 0, "Cancelled acquisition cannot start DNS or HTTP");
const abortDuringRequest = new AbortController();
await rejectsCode(() => acquireOriginalSourceDocument({ source, authority: "original_research", signal: abortDuringRequest.signal,
  resolve: publicResolve, request: async (_url, _address, _timeout, _size, signal) => {
    assert.equal(signal, abortDuringRequest.signal);
    abortDuringRequest.abort();
    return response(documentText);
  } }), "SOURCE_FETCH_ABORTED");
await rejectsCode(() => acquireOriginalSourceDocument({ source: { ...source, url: "http://research.example.test/paper" }, authority: "original_research", resolve: publicResolve, request: async () => response(documentText) }), "SOURCE_URL_UNSAFE");
await rejectsCode(() => acquireOriginalSourceDocument({ source: { ...source, url: "https://127.0.0.1/paper" }, authority: "original_research", resolve: async () => [{ address: "127.0.0.1", family: 4 }], request: async () => response(documentText) }), "SOURCE_SSRF_REJECTED");
await rejectsCode(() => acquireOriginalSourceDocument({ source, authority: "original_research", resolve: async (hostname) => [{ address: hostname === "169.254.169.254" ? hostname : "8.8.8.8", family: 4 }], request: async () => response("", { status: 302, location: "https://169.254.169.254/latest/meta-data" }) }), "SOURCE_SSRF_REJECTED");
await rejectsCode(() => acquireOriginalSourceDocument({ source, authority: "original_research", maxBytes: 8, resolve: publicResolve, request: async () => response(documentText) }), "SOURCE_DOCUMENT_TOO_LARGE");
await rejectsCode(() => acquireOriginalSourceDocument({ source, authority: "original_research", resolve: publicResolve, request: async () => response(documentText, { contentType: "application/pdf" }) }), "SOURCE_CONTENT_TYPE_UNSUPPORTED");

const { createCreatorResearchIntentFromBrief } = await jiti.import("../lib/research/creatorResearchIntent.ts");
const { createEditorialEvidenceSpanCatalog, normalizeRequiredOriginalSourceReceipts } = await jiti.import("../lib/research/editorialEvidenceSpanCatalog.ts");
const cloudUrl = "https://pmc-oa-opendata.s3.amazonaws.com/PMC123.1/PMC123.1.txt";
const doi = "10.1234/example";
const cloudPassage = "The archive article reports global\u00a0observations with uncertainty stated in the paper.";
const cloudText = [
  "", "JOURNAL INFORMATION", "==============================", "NLM Journal ID: Example", "",
  "Example journal", "", "EISSN: 0000-0000", "", "ARTICLE INFORMATION", "==============================",
  "PMCID: PMC123", "DOI: " + doi, "Article version: 1", "", "Example article", "",
  "Example author", "License URL: https://creativecommons.org/licenses/by/4.0/", "",
  "\u009f==============================\u009f", cloudPassage, "", "Data availability", "Available.",
  "References", "Example reference.", "",
].join("\n");
const sha = value => createHash("sha256").update(value).digest("hex");
const start = cloudText.indexOf(cloudPassage);
const textOffsets = { start, end: start + cloudPassage.length, unit: "utf16_code_unit" };
const zip = gzipSync(cloudText);
function archiveIntent(wire, content = cloudText, publication = doi, url = cloudUrl, range = textOffsets) {
  return createCreatorResearchIntentFromBrief([
    "Example original research documentary.", "Required original source: " + url,
    `Original-source blocks <${url}> ${sha(wire)} pmc-cloud-text-v1 ${sha(content)} ${publication} ${range.start}-${range.end}`,
  ].join("\n"));
}
function readArchive(intent, wire, encoding, actualUrl) {
  return prepareRequiredOriginalSources(intent, async input => acquireRequiredOriginalSourceHtmlPassages({
    ...input, resolve: publicResolve, request: async url => {
      if (actualUrl && url.href !== actualUrl) return response("", { status: 302, location: actualUrl });
      return { ...response(wire, { contentType: "binary/octet-stream" }),
        headers: { "content-type": "binary/octet-stream", "content-encoding": encoding } };
    },
  }));
}
const plain = await readArchive(archiveIntent(cloudText), cloudText, "identity");
const zipped = await readArchive(archiveIntent(zip), zip, "gzip");
const plainReceipt = normalizeRequiredOriginalSourceReceipts(plain.receipts, plain.sources)[0];
const zipReceipt = normalizeRequiredOriginalSourceReceipts(zipped.receipts, zipped.sources)[0];
assert.equal(plain.sources[0].summary, cloudPassage.replace(/\s+/gu, " "));
assert.equal(zipped.sources[0].summary, plain.sources[0].summary);
assert.equal(zipReceipt.documentSha256, sha(zip));
assert.equal(zipReceipt.representation.decodedSha256, sha(cloudText));
assert.deepEqual(Buffer.from(zipReceipt.representation.downloadedBase64, "base64"), zip);
assert.notEqual(zipReceipt.sourceId, plainReceipt.sourceId);
assert.notEqual(createEditorialEvidenceSpanCatalog(plain.sources, [plainReceipt]).spans[0].spanId,
  createEditorialEvidenceSpanCatalog(zipped.sources, [zipReceipt]).spans[0].spanId);
const invalidArchive = (operation, reason) => assert.rejects(operation, error => error?.code === reason || error?.message === reason);
await invalidArchive(readArchive(archiveIntent(cloudText), cloudText + "changed", "identity"), "REQUIRED_SOURCE_DIGEST_MISMATCH");
await invalidArchive(readArchive(archiveIntent(cloudText, cloudText + "changed"), cloudText, "identity"), "PMC_ARCHIVE_DECODED_DIGEST_MISMATCH");
await invalidArchive(readArchive(archiveIntent(cloudText, cloudText, "10.1234/other"), cloudText, "identity"), "PMC_ARCHIVE_IDENTITY_MISMATCH");
const wrongVersion = cloudText.replace("Article version: 1", "Article version: 2");
await invalidArchive(readArchive(archiveIntent(wrongVersion, wrongVersion), wrongVersion, "identity"), "PMC_ARCHIVE_IDENTITY_MISMATCH");
const htmlMasquerade = "<!DOCTYPE html><p>Example archive.</p>";
await invalidArchive(readArchive(archiveIntent(htmlMasquerade, htmlMasquerade), htmlMasquerade, "identity"), "PMC_ARCHIVE_FULL_TEXT_INVALID");
await invalidArchive(readArchive(archiveIntent(cloudText), cloudText, "br"), "PMC_ARCHIVE_ENCODING_UNSUPPORTED");
await invalidArchive(readArchive(archiveIntent(zip), zip, "identity"), "PMC_ARCHIVE_ENCODING_MISMATCH");
const oversizedText = cloudText + "A".repeat(256 * 1024);
const oversized = gzipSync(oversizedText);
await invalidArchive(readArchive(archiveIntent(oversized, oversizedText), oversized, "gzip"), "PMC_ARCHIVE_GZIP_INVALID_OR_OVERSIZED");
const corrupt = zip.subarray(0, zip.length - 1);
await invalidArchive(readArchive(archiveIntent(corrupt), corrupt, "gzip"), "PMC_ARCHIVE_GZIP_INVALID_OR_OVERSIZED");
await invalidArchive(readArchive(archiveIntent(cloudText, cloudText, doi, cloudUrl,
  { ...textOffsets, start: start + 1 }), cloudText, "identity"), "REQUIRED_SOURCE_BLOCK_NOT_FOUND");
await invalidArchive(readArchive(archiveIntent(cloudText), cloudText, "identity",
  cloudUrl.replaceAll("PMC123", "PMC124")), "REQUIRED_SOURCE_IDENTITY_MISMATCH");
assert.throws(() => normalizeRequiredOriginalSourceReceipts([{ ...zipReceipt, representation: undefined }], zipped.sources),
  /REQUIRED_ORIGINAL_SOURCE_RECEIPT_INVALID/u);
assert.throws(() => normalizeRequiredOriginalSourceReceipts([{ ...zipReceipt, sourceId: plainReceipt.sourceId }], zipped.sources),
  /REQUIRED_ORIGINAL_SOURCE_RECEIPT_INVALID/u);
assert.throws(() => normalizeRequiredOriginalSourceReceipts([{ ...zipReceipt,
  blocks: [{ ...zipReceipt.blocks[0], rawStart: start + 1 }] }], zipped.sources), /REQUIRED_ORIGINAL_SOURCE_RECEIPT_INVALID/u);
assert.throws(() => normalizeRequiredOriginalSourceReceipts([{ ...zipReceipt,
  representation: { ...zipReceipt.representation, downloadedBase64: Buffer.from("changed").toString("base64") } }], zipped.sources),
  /REQUIRED_ORIGINAL_SOURCE_RECEIPT_INVALID/u);
console.log("PMC_VERSIONED_ORIGINAL_TRANSPORT=PASS exact wire and text pins, bounded gzip, identity and stale-offset controls");


const { HTML_CAPTURE_FORMAT, serializeHtmlSourceCapture } = await jiti.import("../lib/research/originalSourceRepresentation.ts");
const captureStore = await mkdtemp(join(tmpdir(), "velto-html-capture-test-"));
const previousCaptureStore = process.env.VELTO_ORIGINAL_HTML_CAPTURE_DIR;
process.env.VELTO_ORIGINAL_HTML_CAPTURE_DIR = captureStore;
try {
  const htmlUrl = "https://capture.example.invalid/scientific-schedule";
  const paragraph = "<p>The 2040 target is 30 per cent for the named party group.</p>";
  const makeHtml = marker => "<!DOCTYPE html><title>Scientific schedule</title><form><input value=\"" + marker + "\"></form>" + paragraph;
  const original = makeHtml("old");
  const newRepresentation = makeHtml("new-metadata");
  const makeCapture = async (html, url = htmlUrl) => {
    const documentSha256 = sha(html);
    const serialized = serializeHtmlSourceCapture({ format: HTML_CAPTURE_FORMAT, url,
      acquiredAt: "2026-12-02T18:00:00.000Z", contentType: "text/html; charset=utf-8",
      documentSha256, downloadedBase64: Buffer.from(html).toString("base64") });
    const captureSha256 = sha(serialized);
    await writeFile(join(captureStore, captureSha256 + ".json"), serialized, { mode: 0o600, flag: "wx" });
    return { captureSha256, documentSha256, serialized, start: html.indexOf(paragraph) };
  };
  const first = await makeCapture(original);
  const second = await makeCapture(newRepresentation);
  const intent = (capture, offset = capture.start, url = htmlUrl, docSha = capture.documentSha256) =>
    createCreatorResearchIntentFromBrief([
      "Scientific schedule.", "Required original source: " + url,
      `Original-source blocks <${url}> ${docSha} html-capture-v1 ${capture.captureSha256} ${offset}-${offset + paragraph.length}`,
    ].join("\n"));
  let unintendedRequests = 0;
  const reuse = selection => prepareRequiredOriginalSources(selection, input =>
    acquireRequiredOriginalSourceHtmlPassages({ ...input, resolve: publicResolve,
      request: async () => { unintendedRequests += 1; return response(newRepresentation); } }));
  const originalSet = await reuse(intent(first));
  assert.deepEqual(await reuse(intent(first)), originalSet);
  const originalReceipt = normalizeRequiredOriginalSourceReceipts(originalSet.receipts, originalSet.sources)[0];
  assert.equal(sha(Buffer.from(originalReceipt.htmlCapture.downloadedBase64, "base64")), first.documentSha256);
  const replacement = await reuse(intent(second));
  const newReceipt = normalizeRequiredOriginalSourceReceipts(replacement.receipts, replacement.sources)[0];
  const span = (set, receipt) => createEditorialEvidenceSpanCatalog(set.sources, [receipt]).spans[0];
  assert.equal(span(originalSet, originalReceipt).text, span(replacement, newReceipt).text);
  assert.notEqual(span(originalSet, originalReceipt).sourceId, span(replacement, newReceipt).sourceId);
  assert.notEqual(span(originalSet, originalReceipt).spanId, span(replacement, newReceipt).spanId);
  assert.equal(unintendedRequests, 0);
  await invalidArchive(reuse(intent(first, first.start + 1)), "REQUIRED_SOURCE_BLOCK_NOT_FOUND");
  await invalidArchive(reuse(intent(first, first.start, htmlUrl + "-different")), "REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  await invalidArchive(reuse(intent(first, first.start, htmlUrl, second.documentSha256)), "REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  assert.throws(() => normalizeRequiredOriginalSourceReceipts([{ ...originalReceipt, htmlCapture: undefined }], originalSet.sources), /RECEIPT_INVALID/u);
  assert.throws(() => normalizeRequiredOriginalSourceReceipts([{ ...originalReceipt, htmlCapture: {
    ...originalReceipt.htmlCapture, acquiredAt: "2026-12-03T18:00:00.000Z" } }], originalSet.sources), /RECEIPT_INVALID/u);
  assert.throws(() => normalizeRequiredOriginalSourceReceipts([{ ...originalReceipt,
    blocks: [{ ...originalReceipt.blocks[0], rawStart: first.start + 1 }] }], originalSet.sources), /RECEIPT_INVALID/u);
  const stored = join(captureStore, first.captureSha256 + ".json");
  await writeFile(stored, first.serialized + " ");
  await invalidArchive(reuse(intent(first)), "REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  await rm(stored);
  await symlink(join(captureStore, second.captureSha256 + ".json"), stored);
  await invalidArchive(reuse(intent(first)), "ELOOP");
  await invalidArchive(reuse(intent({ ...first, captureSha256: "1".repeat(64) })), "ENOENT");
  assert.equal(unintendedRequests, 0);
  console.log("HTML_IMMUTABLE_ORIGINAL_CAPTURE=PASS exact file and bytes, drift, stale evidence, forged offsets, identity and fail-closed checks");
} finally {
  if (previousCaptureStore === undefined) delete process.env.VELTO_ORIGINAL_HTML_CAPTURE_DIR;
  else process.env.VELTO_ORIGINAL_HTML_CAPTURE_DIR = previousCaptureStore;
  await rm(captureStore, { recursive: true, force: true });
}

const { executeCreatorScriptBuildEditorialGroundingProvider } =
  await jiti.import("../lib/creator/creatorScriptBuildProviders.server.ts");
const { MATERIAL_GROUNDING_POLICY, createEditorialMaterialCoverage, materializeEditorialMaterialPartition, validateEditorialGrounding } =
  await jiti.import("../lib/creator/creatorScriptBuildEditorialGrounding.ts");
{
  const fixtures = [
    ["\tIn 2024, “A\u0301” measured 4.5%.\r\n", "Under full compliance, the projection was −0.2 °C.\u00a0"],
    ["If all firms comply, annual output falls by 12.5 Gg in 2032; ", "the estimate excludes overseas plants, and only applies after 1 January 2030."],
    ["The plan reports “🔬 results”\u00a0at 2.8 Gt.\n", "It places the upper bound at 4.1 Gt."],
  ];
  const claims = fixtures.map((pieces, index) => ({ claimId: "partition-" + index, text: pieces.join("") }));
  const value = { policy: MATERIAL_GROUNDING_POLICY, pairs: claims.map((claim, index) => ({
    ...claim, evidenceId: "fixture-evidence-" + index, claimType: "FACT", propositionKind: "document_assertion",
    origin: null, source: { id: "fixture-source", url: "https://fixture.invalid/report", title: "Fixture report", author: null, publisher: "Fixture" },
    excerpt: claim.text,
  })) };
  const wire = { claims: claims.map(({ claimId }, index) => ({ claimId,
    internalCuts: [fixtures[index][0].length] })) };
  const expected = { claims: claims.map(({ claimId }, index) => ({ claimId, components: fixtures[index] })) };
  assert.deepEqual(materializeEditorialMaterialPartition(value, wire), expected);
  const uncut = { claims: claims.map(({ claimId }) => ({ claimId, internalCuts: [] })) };
  assert.deepEqual(materializeEditorialMaterialPartition(value, uncut), {
    claims: claims.map(({ claimId, text }) => ({ claimId, components: [text] })),
  });
  const run = runJson => executeCreatorScriptBuildEditorialGroundingProvider({
    ownerId: "fixture-owner", projectId: "fixture-project", operationId: "fixture-op", value, runJson,
  });
  const assessment = pairs => ({ claims: expected.claims.map(({ claimId, components }, index) => ({ claimId, scope: "complete", gap: null,
    components: components.map(text => ({ text, proof: [{
      evidenceId: value.pairs[index].evidenceId, range: { first: 0, last: pairs[index].quoteSpans.length - 1 }, cell: null,
    }] })),
  })) });
  let requests = 0;
  const grounded = await run(request => {
    requests += 1;
    if (requests === 1) {
      assert.equal(request.schemaName, "creator_script_build_grounding_partition");
      assert.deepEqual(Object.keys(request.user), ["claims"]);
      assert.deepEqual(request.user.claims.map(({ claimId, chunks }) => ({
        claimId, text: chunks.map(([, fragment]) => fragment).join(""),
      })), claims);
      assert(request.user.claims.every(row => Object.keys(row).sort().join(",") === "chunks,claimId,text"));
      assert.deepEqual(request.user.claims.map(({ text }) => text), claims.map(({ text }) => text));
      assert.match(request.system, /Chunks list possible boundaries, not proposed components/u);
      assert(request.user.claims.every((row, index) => wire.claims[index].internalCuts.every(cut => row.chunks.some(chunk => chunk[0] === cut))));
      assert(request.user.claims.every(row => row.chunks.at(-1)[0] === null));
      assert.deepEqual(request.schema.properties.claims.items.properties.internalCuts,
        { type: "array", minItems: 0, maxItems: 11, items: { type: "integer" } });
      return wire;
    }
    assert.equal(request.schemaName, "creator_script_build_grounding_coverage");
    assert.equal(request.logicalOperationId, "fixture-op:coverage");
    assert.deepEqual(request.user.plan, expected);
    assert.deepEqual(request.user.pairs.map(({ quoteSpans, ...pair }) =>
      ({ ...pair, excerpt: quoteSpans.join("") })), value.pairs);
    return assessment(request.user.pairs);
  });
  assert.equal(requests, 2);
  assert.equal(validateEditorialGrounding(value, grounded).materialSupport.size, fixtures.length);

  const invalidPartition = /CREATOR_SCRIPT_BUILD_PREFREEZE_GROUNDING_RESPONSE_INVALID/u;
  for (const mutate of [
    plan => { plan.claims[0].internalCuts.push(claims[0].text.length); },
    plan => { plan.claims[0].internalCuts.unshift(plan.claims[0].internalCuts[0] + 6); },
    plan => { plan.claims[0].internalCuts.push(plan.claims[0].internalCuts[0]); },
    plan => { plan.claims[0].internalCuts = Array(12).fill(1); },
    plan => { plan.claims[0].internalCuts[0] = null; },
    plan => { plan.claims[0].componentEnds = plan.claims[0].internalCuts; delete plan.claims[0].internalCuts; },
    plan => { plan.claims[0].internalCuts[0] -= 1; }, // Inside a CRLF boundary.
    plan => { plan.claims[0].internalCuts[0] = 0; },
    plan => { plan.claims[0].internalCuts[0] = 1999; },
    plan => { plan.claims[2].internalCuts[0] = claims[2].text.indexOf("🔬") + 1; },
    plan => { plan.claims[0].internalCuts[0] = String(plan.claims[0].internalCuts[0]); },
    plan => { plan.claims[1].claimId += "-altered"; },
    plan => { plan.claims[1].claimId = plan.claims[0].claimId; },
    plan => { plan.claims[0].text = "Invented text."; },
    plan => { plan.claims[0].components = fixtures[0].map(text => text.replace(/[,.]/gu, "")); },
    plan => { plan.claims[1].components = fixtures[1].map(text => text.replace("If all firms comply, ", "")); },
    plan => { plan.claims[0].components = fixtures[0].map(text => text.normalize("NFC").replace(/\s+/gu, " ")); },
  ]) {
    const invalid = structuredClone(wire);
    mutate(invalid);
    assert.throws(() => materializeEditorialMaterialPartition(value, invalid), invalidPartition);
  }
  for (const text of [fixtures[0][0].replace(",", ""), fixtures[0][0].normalize("NFC"), fixtures[0][0].trim()]) {
    const altered = structuredClone(grounded);
    altered.assessment.claims[0].components[0].text = text;
    assert.throws(() => validateEditorialGrounding(value, altered), invalidPartition);
  }
  for (const mutate of [
    proof => { proof.range = { first: 1, last: 0 }; },
    proof => { proof.range = { first: 0, last: 99 }; },
    proof => { proof.range = { first: -1, last: 0 }; },
    proof => { proof.range = { first: 0, last: 0.5 }; },
    proof => { proof.range = [0, 2]; }, // No disjoint span lists.
    proof => { proof.evidenceId = value.pairs[1].evidenceId; }, // Belongs to a different claim.
    proof => { proof.evidenceId = "forged-passage"; },
    proof => { proof.quote = "Fabricated quotation."; },
    proof => { proof.cell = { row: 0, column: 0 }; },
  ]) {
    // The raw selection validator still rejects malformed proof. R4's provider
    // boundary quarantines only the affected claim, retaining valid siblings.
    const coverage = createEditorialMaterialCoverage(value);
    const raw = assessment(coverage.pairs);
    mutate(raw.claims[0].components[0].proof[0]);
    assert.throws(() => coverage.materialize(raw), invalidPartition);
    let dispatches = 0;
    const isolated = await run(request => {
      dispatches += 1;
      if (request.schemaName.endsWith("_partition")) return wire;
      return raw;
    });
    assert.equal(dispatches, 2);
    assert.deepEqual(isolated.plan, grounded.plan);
    const [quarantined, ...retained] = isolated.assessment.claims;
    assert.equal(quarantined.claimId, claims[0].claimId);
    assert.equal(quarantined.scope, "uncertain");
    assert.match(quarantined.gap, /failed validation; fresh assessment required/u);
    assert.deepEqual(quarantined.components, fixtures[0].map(text => ({ text, proof: [] })));
    assert.deepEqual(retained, grounded.assessment.claims.slice(1));
    const review = validateEditorialGrounding(value, isolated);
    assert.deepEqual([...review.materialSupport], [...validateEditorialGrounding(value, grounded).materialSupport].slice(1));
    assert(!review.materialSupport.has(claims[0].claimId));
    assert(review.reviews.filter(row => row.claimId === claims[0].claimId)
      .every(row => row.verdict === "partial" && row.quote === null));
  }
  // Malformed claim envelopes are not claim-local defects: fail the entire response.
  for (const mutate of [
    response => { response.claims.pop(); },
    response => { response.claims[1].claimId = response.claims[0].claimId; },
    response => { response.claims[0].claimId = "unadmitted-claim"; },
  ]) {
    await assert.rejects(run(request => {
      if (request.schemaName.endsWith("_partition")) return wire;
      const response = assessment(request.user.pairs);
      mutate(response);
      return response;
    }), invalidPartition);
  }
  const duplicate = structuredClone(grounded);
  duplicate.assessment.claims[0].components[0].proof.push(duplicate.assessment.claims[0].components[0].proof[0]);
  assert.throws(() => validateEditorialGrounding(value, duplicate), invalidPartition);
  const insufficient = await run(request => {
    if (request.schemaName.endsWith("_partition")) return wire;
    const response = assessment(request.user.pairs);
    response.claims[0].components[1].proof[0].range = { first: 0, last: 0 };
    return response;
  });
  assert.equal(validateEditorialGrounding(value, insufficient).materialSupport.has(claims[0].claimId), false);
  console.log("SOURCE_AWARE_EXACT_SELECTION=PASS order, continuity, passage and claim identity, exact reconstruction and insufficient authentic evidence");
  const textOnly = { claims: claims.map(({ claimId, text }) => ({ claimId, components: [text] })) };
  let invalidDispatches = 0;
  await assert.rejects(run(() => { invalidDispatches += 1; return textOnly; }), invalidPartition);
  assert.equal(invalidDispatches, 1, "invalid partition must stop before coverage");
  console.log("SOURCE_BLIND_EXACT_PARTITION=PASS immutable Unicode, punctuation, whitespace and qualifier spans; malformed partitions stop before coverage");
}

{
  const source = { id: "original:table", url: "https://fixture.invalid/table", title: "Original table", author: null, publisher: "Fixture" };
  const components = [
    "Non-Article 5 parties reduce emissions by 15% in 2036. ",
    "Article 5 Group 1 parties reduce emissions by 20% in 2045. ",
    "Article 5 Group 2 parties reduce emissions by 25% in 2047.",
  ];
  const text = components.join("");
  const original = { documentSha256: "a".repeat(64), passageSha256: "b".repeat(64), start: 0, end: 250, noteEvidenceIds: ["original-note"] };
  const table = JSON.stringify({ columns: [["Non-Article 5 parties", 2], ["Article 5 Group 1", 2], ["Article 5 Group 2", 2]],
    rows: [["15 per cent reduction", "2036", "20 per cent reduction", "2045", "25 per cent reduction", "2047"]] });
  const pair = { claimId: "table-claim", evidenceId: "original-table", text, claimType: "FACT",
    propositionKind: "document_assertion", origin: null, source, excerpt: table, original };
  const note = { ...pair, evidenceId: "original-note", excerpt: "The schedule gives a distinct start year for participating groups.",
    original: { ...original, noteEvidenceIds: [] } };
  const input = { policy: MATERIAL_GROUNDING_POLICY, pairs: [pair, note] };
  const execute = (internalCuts, selections, callback = () => {}) =>
    executeCreatorScriptBuildEditorialGroundingProvider({
      ownerId: "table-owner", projectId: "table-project", operationId: "table-op", value: input,
      runJson: request => {
        callback(request.schemaName);
        if (request.schemaName.endsWith("_partition")) {
          assert.deepEqual(Object.keys(request.user), ["claims"], "partition must remain source-blind");
          return { claims: [{ claimId: pair.claimId, internalCuts }] };
        }
        return { claims: [{ claimId: pair.claimId, scope: "complete", gap: null,
          components: request.user.plan.claims[0].components.map((component, index) => ({
            text: component, proof: selections[index].map(column => ({ evidenceId: pair.evidenceId, range: null, cell: { row: 0, column } })),
          })) }] };
      },
    });
  const cuts = components.slice(0, -1).map((_, index) => components.slice(0, index + 1).join("").length);
  const grounded = await execute(cuts, [[1], [3], [5]]);
  assert.deepEqual(grounded.plan.claims[0].components, components);
  const originalReview = validateEditorialGrounding(input, grounded);
  assert.equal(originalReview.materialSupport.get(pair.claimId).length, 3);
  assert(originalReview.materialSupport.get(pair.claimId).every(component => component.evidenceIds.includes(note.evidenceId)));
  const partial = await execute(cuts, [[1], [3], []]);
  assert.equal(validateEditorialGrounding(input, partial).materialSupport.has(pair.claimId), false);
  const wrongGroup = await execute(cuts, [[1], [5], [3]]);
  const rawWrongGroup = structuredClone(grounded);
  rawWrongGroup.assessment.claims[0].components[1].proof =
    structuredClone(grounded.assessment.claims[0].components[2].proof);
  assert.throws(() => validateEditorialGrounding(input, rawWrongGroup), /PREFREEZE_GROUNDING_RESPONSE_INVALID/u);
  assert.deepEqual(wrongGroup.plan, grounded.plan);
  assert.equal(wrongGroup.assessment.claims[0].scope, "uncertain");
  assert.deepEqual(wrongGroup.assessment.claims[0].components, components.map(text => ({ text, proof: [] })));
  assert.equal(validateEditorialGrounding(input, wrongGroup).materialSupport.has(pair.claimId), false);
  let calls = 0;
  await assert.rejects(execute([], [[1, 3, 5]], () => { calls++; }),
    /CREATOR_SCRIPT_BUILD_TABLE_COMPONENT_REQUIRES_ATOMIC_SCOPE/u);
  assert.equal(calls, 1, "reject incompatible group grouping before dispatching coverage");
  console.log("ATOMIC_TABLE_COVERAGE=PASS exact group components, linked footnote, missing and wrong group rejection");

  const { executeCreatorScriptBuildEditorialProposalProvider } =
    await jiti.import("../lib/creator/creatorScriptBuildProviders.server.ts");
  const sources = [{ sourceId: source.id, url: source.url, title: source.title, sourceMetadata: {} }];
  const candidateSpans = [
    { sourceId: source.id, spanId: pair.evidenceId, text: table },
    { sourceId: source.id, spanId: note.evidenceId, text: note.excerpt },
  ];
  const verifiedEvidenceInventory = [
    { spanId: pair.evidenceId, requiredSpanIds: [note.evidenceId] },
    { spanId: note.evidenceId, requiredSpanIds: [] },
  ];
  const withNotes=JSON.parse(table);
  withNotes.rows.push(["Identical value:", "2036", "", "", "", ""]);
  withNotes.notes=[{start:250,end:320,sha256:"c".repeat(64),cells:[[0,1]]}];
  candidateSpans[0].text=JSON.stringify(withNotes);
  const select = spanId => ({ spanId, stance: "supports", contextNote: null });
  const item = text => ({
    claim: { text, claimType: "FACT", propositionKind: "document_assertion",
      origin: { referencedWork: source.url, attributedEntity: null } },
    supportingEvidence: { spanId: pair.evidenceId, contextNote: null },
    evidenceSelections: [select(note.evidenceId)],
  });
  let units;
  const unitId = column => `table-unit:${pair.evidenceId}:0:${column}`;
  const propose = (items, calls, inventory=verifiedEvidenceInventory, offlineSupportReference=false) => executeCreatorScriptBuildEditorialProposalProvider({
    offlineSupportReference,
    ownerId: "table-owner", projectId: "table-project",
    value: { topic: "Schedule", creatorProfile: {}, sourceResearchPurposes: {}, sources, candidateSpans, verifiedEvidenceInventory:inventory },
    recovery: { buildId:"synthetic-build",runStep: (step, closure) => closure("synthetic-proposal",step.proposalWireVersion) },
    runJson: async request => {
      calls.push(request.schemaName);
      if (request.schemaName === "creator_script_build_editorial_proposal") {
        units=request.user.verifiedTableUnits;
        const union=request.schema.properties.items.items;
        if (inventory[0].requiredSpanIds.length) {
          assert.equal(units.length,4);
          assert(request.system.indexOf("First reserve items") <
            request.system.indexOf("For evidence-required prose"));
          assert.deepEqual(request.user.candidateSpans, []);
          assert.deepEqual(request.user.verifiedEvidenceInventory, []);
          assert.deepEqual(request.user.verifiedTableNotes, [{
            sourceId: source.id, sourceUrl: source.url, spanId: note.evidenceId, text: note.excerpt,
          }]);
          assert.deepEqual(union.anyOf.map(branch=>branch.required),[["tableUnitIds"],["tableNoteSpanId"]]);
          assert.deepEqual(union.anyOf[0].properties.tableUnitIds.items.enum,units.map(unit=>unit.id));
          assert.equal(union.anyOf[0].properties.tableUnitIds.maxItems, 1);
          assert.deepEqual(request.user.proposalCapacity, { canonicalItems: 30, evidenceSelections: 90, selectionsPerItem: 12 });
          assert.deepEqual(union.anyOf[1].properties.tableNoteSpanId.enum,[note.evidenceId]);
          assert.deepEqual(units[0].cells,["15 per cent reduction","2036"]);
          assert.deepEqual(units[0].applicableNoteSpanIds,[note.evidenceId]);
          assert.deepEqual(units[1].applicableNoteSpanIds,[]);
          assert(units.every(unit=>unit.requiredSpanIds.includes(note.evidenceId)));
        } else {
          assert.deepEqual(units,[]);
          assert.deepEqual(request.user.verifiedTableNotes,[]);
        }
        return { items, unresolvedTopics: [{ topic: "Enforcement", reason: "No verified findings in the packet" }] };
      }
      assert.equal(request.schemaName, "creator_script_build_claim_origin_adjudication");
      return { claims: request.user.claims.map(({ claimId, propositionKind, origin }) => ({ claimId, propositionKind, origin })) };
    },
  });
  const admitted=await propose([0,2,4].map(column=>({tableUnitIds:[unitId(column)]})),[]);
  const tableAndNote=[{tableUnitIds:[unitId(0)]},{tableNoteSpanId:note.evidenceId}];
  assert.deepEqual((await propose(tableAndNote,[],verifiedEvidenceInventory,true)).proposal,
    (await propose(tableAndNote,[])).proposal);
  const legacyGrouped=await propose([{tableUnitIds:[unitId(0),unitId(2),unitId(4)]}],[]);
  assert.deepEqual(legacyGrouped.proposal, admitted.proposal);
  assert.deepEqual(admitted.proposal.items.map(({claim})=>claim.text),[0,2,4].map(column=>units.find(unit=>unit.id===unitId(column)).text));
  assert(admitted.proposal.items.every(({evidenceSelections})=>evidenceSelections.length===2 &&
    evidenceSelections.every(selection=>selection.sourceId===source.id)));
  assert.match(admitted.proposal.items[0].claim.text,/subject to the marked table note/u);
  assert.doesNotMatch(admitted.proposal.items[1].claim.text,/subject to the marked table note/u);
  const blockedCalls=[];
  let diagnostics;
  const readClaims = diagnostics => Object.keys(diagnostics).filter(key => key.startsWith("claimTextPart")).sort()
    .map(key => JSON.parse(diagnostics[key])).join("");
  const rejectedText=components.map(component=>component.trim().slice(0,-1)).join("; ")+" contact jane@example.test or token sk-fakefaketokenfortestonly.";
  await assert.rejects(propose([item(rejectedText)],blockedCalls),error=>{
    diagnostics=error.diagnostics;
    return error.code==="CREATOR_SCRIPT_BUILD_TABLE_UNIT_SELECTION_REQUIRED";
  });
  assert.deepEqual(blockedCalls,["creator_script_build_editorial_proposal"]);
  assert.equal(diagnostics.buildId,"synthetic-build");
  assert.equal(diagnostics.proposalItemIndex,0);
  assert.equal(diagnostics.tableSpanId,pair.evidenceId);
  assert.equal(diagnostics.mandatoryNoteSpanIds,note.evidenceId);
  assert.match(diagnostics.verifiedGroups,/Non-Article 5.*Group 1.*Group 2/u);
  assert.match(readClaims(diagnostics),/\[redacted\]/u);
  assert(readClaims(diagnostics).includes("Article 5 Group 2"));
  assert(diagnostics.claimTextRedactedOrTruncated);
  assert.doesNotMatch(JSON.stringify(diagnostics),/jane@example|sk-fake/u);
  assert.equal((await propose([item(rejectedText)],[]).catch(error=>error.diagnostics)).proposalClaimId,diagnostics.proposalClaimId);
  const footnoteOnly = item(rejectedText);
  footnoteOnly.supportingEvidence = { spanId: note.evidenceId, contextNote: null };
  footnoteOnly.evidenceSelections = ["baseline", "exception", "milestone"].map(contextNote => ({
    ...select(note.evidenceId), contextNote,
  }));
  const noteCalls = [];
  await assert.rejects(propose([footnoteOnly], noteCalls), error => {
    assert.equal(error.diagnostics.reason, "prose item cited a linked table footnote instead of selecting row-and-group units");
    assert.equal(error.diagnostics.mandatoryNoteSpanIds, note.evidenceId);
    assert.equal(error.diagnostics.tableSpanId, null);
    assert.equal(error.diagnostics.sourceIdentitySha256, diagnostics.sourceIdentitySha256);
    assert(!Object.hasOwn(error.diagnostics, "verifiedRejectedUnit"));
    assert.doesNotMatch(JSON.stringify(error.diagnostics), /jane@example|sk-fake/u);
    return error.code === "CREATOR_SCRIPT_BUILD_TABLE_UNIT_SELECTION_REQUIRED";
  });
  assert.deepEqual(noteCalls, ["creator_script_build_editorial_proposal"]);

  const admittedNote = await propose([{ tableNoteSpanId: note.evidenceId }], []);
  assert.equal(admittedNote.proposal.items[0].claim.text, note.excerpt);
  assert.deepEqual(admittedNote.proposal.items[0].evidenceSelections, [{ ...select(note.evidenceId), sourceId: source.id }]);
  for (const noteItems of [
    [{ tableNoteSpanId: "unverified-note" }],
    [{ tableNoteSpanId: note.evidenceId }, { tableNoteSpanId: note.evidenceId }],
  ]) {
    const invalidNoteCalls = [];
    await assert.rejects(propose(noteItems, invalidNoteCalls), /TABLE_UNIT_SELECTION_REQUIRED/u);
    assert.deepEqual(invalidNoteCalls, ["creator_script_build_editorial_proposal"]);
  }

  const overflow = Array.from({ length: 11 }, () => ({ tableUnitIds: [unitId(0), unitId(2), unitId(4)] }));
  const overflowCalls = [];
  await assert.rejects(propose(overflow, overflowCalls), error => {
    assert.equal(error.code, "CREATOR_SCRIPT_BUILD_EDITORIAL_PROPOSAL_CAPACITY_EXCEEDED");
    assert.equal(error.retryability, "NON_RETRYABLE");
    assert.equal(error.diagnostics.exceeded, "items");
    assert.equal(error.diagnostics.rawItemCount, 11);
    assert.equal(error.diagnostics.tableUnitSelectionCount, 33);
    assert.equal(error.diagnostics.canonicalItemCount, 33);
    assert.equal(error.diagnostics.evidenceSelectionCount, 66);
    assert.equal(JSON.parse(error.diagnostics.firstItemOverflow).proposalItemIndex, 10);
    assert.equal(error.diagnostics.firstEvidenceOverflow, null);
    return true;
  });
  assert.deepEqual(overflowCalls, ["creator_script_build_editorial_proposal"]);

  const markedUnit = unitId(0);
  const distinctRow = `table-unit:${pair.evidenceId}:1:0`;
  const captureRejection = async (items, inventory) => {
    let captured;
    await assert.rejects(propose(items, [], inventory), error => {
      captured = error.diagnostics;
      return error.code === "CREATOR_SCRIPT_BUILD_TABLE_UNIT_SELECTION_REQUIRED";
    });
    return captured;
  };
  const withinItem = await captureRejection([{ tableUnitIds: [markedUnit, markedUnit] }]);
  assert.deepEqual(JSON.parse(withinItem.verifiedRejectedUnit), {
    id: markedUnit, row: 0, column: 0, unitSelectionIndex: 1, applicableNoteIndexes: [0],
  });
  assert.deepEqual(JSON.parse(withinItem.conflictingUnitSelection), {
    proposalItemIndex: 0, unitSelectionIndex: 0,
  });
  assert.equal(withinItem.mandatoryNoteSpanIds, note.evidenceId);
  assert.equal(withinItem.reason, "duplicate verified table unit");
  assert.equal(readClaims(withinItem), admitted.proposal.items[0].claim.text);

  const acrossItems = await captureRejection([
    { tableUnitIds: [distinctRow, markedUnit] }, { tableUnitIds: [unitId(2)] }, { tableUnitIds: [markedUnit] },
  ]);
  assert.equal(acrossItems.proposalItemIndex, 2);
  assert.deepEqual(JSON.parse(acrossItems.verifiedRejectedUnit), {
    id: markedUnit, row: 0, column: 0, unitSelectionIndex: 0, applicableNoteIndexes: [0],
  });
  assert.deepEqual(JSON.parse(acrossItems.conflictingUnitSelection), {
    proposalItemIndex: 0, unitSelectionIndex: 1,
  });
  assert.equal((await propose([{ tableUnitIds: [distinctRow, markedUnit] }], [])).proposal.items.length, 2);

  const unavailable = await captureRejection([{ tableUnitIds: [markedUnit] }], [
    { spanId: pair.evidenceId, requiredSpanIds: [] }, verifiedEvidenceInventory[1],
  ]);
  const malformed = await captureRejection([{ tableUnitIds: [`token=fake-private-value:${markedUnit}`] }]);
  for (const rejection of [unavailable, malformed]) {
    assert.equal(rejection.reason, "unknown verified table unit");
    assert.equal(rejection.sourceIdentitySha256, null);
    assert.equal(rejection.tableSpanId, null);
    assert(!Object.hasOwn(rejection, "verifiedRejectedUnit"));
    assert(!Object.hasOwn(rejection, "conflictingUnitSelection"));
    assert(!JSON.stringify(rejection).includes("fake-private-value"));
  }
  for (const rejected of [
    [{tableUnitIds:["table-unit:other-document:0:0"]}],
    [{tableUnitIds:[`table-unit:${pair.evidenceId}:1:2`]}],
  ]) await assert.rejects(propose(rejected,[]),/CREATOR_SCRIPT_BUILD_TABLE_UNIT_SELECTION_REQUIRED/u);
  await assert.rejects(propose([{tableUnitIds:[unitId(0)],claim:{text:"Invented comparison."}}],[]),/EDITORIAL_PROPOSAL_INVALID/u);
  await assert.rejects(propose([{tableUnitIds:[unitId(0)]}],[],[
    {spanId:pair.evidenceId,requiredSpanIds:[]},verifiedEvidenceInventory[1],
  ]),/CREATOR_SCRIPT_BUILD_TABLE_UNIT_SELECTION_REQUIRED/u);

  const groundedTable={...pair,text:admitted.proposal.items[0].claim.text,excerpt:candidateSpans[0].text};
  const planInput={policy:MATERIAL_GROUNDING_POLICY,pairs:[groundedTable,{...note,text:groundedTable.text}]};
  const coveragePlan=materializeEditorialMaterialPartition(planInput,{claims:[{claimId:groundedTable.claimId,internalCuts:[]}]});
  const verifyRow=(row,quote)=>validateEditorialGrounding(planInput,{plan:coveragePlan,assessment:{claims:[{
    claimId:groundedTable.claimId,scope:"complete",gap:null,components:[{text:groundedTable.text,
      proof:[{evidenceId:pair.evidenceId,quote,cell:{row,column:1}}],
    }],
  }]}}).materialSupport;
  assert(verifyRow(0,JSON.stringify(withNotes.rows[0].slice(0,2)).slice(1,-1)).get(pair.claimId)[0].evidenceIds.includes(note.evidenceId));
  assert.throws(()=>verifyRow(1,JSON.stringify(withNotes.rows[1].slice(0,2)).slice(1,-1)),/PREFREEZE_GROUNDING_RESPONSE_INVALID/u);
  console.log("VERIFIED_TABLE_UNITS=PASS multi-group selection, exact row proof, required notes, forbidden free text and bounded diagnostics");
  console.log("TABLE_DUPLICATE_TRACEABILITY=PASS verified row, applicable notes and first conflicting occurrence");
  console.log("TABLE_NOTE_PROSE_EXCLUSION=PASS verified units and exact standalone notes are server-constructed");

  const measurement = "Under full compliance and versus a scenario without HFC controls, the assessment projects avoiding 5.6 GtCO₂-eq yr⁻¹ in 2100.";
  const supported = "Under full compliance and versus a scenario without HFC controls, the assessment projects avoiding 5.6 gigatonnes of carbon dioxide equivalent per year in 2100.";
  for (const [assertion, proof, expected] of [
    [supported, measurement, true],
    [supported.replace("equivalent per year", "equivalent emissions per year"), measurement, true],
    [supported.replace("5.6", "5.7"), measurement, false],
    [supported.replace("gigatonnes", "gigagrams"), measurement, false],
    [supported.replace("carbon dioxide equivalent", "carbon dioxide"), measurement, false],
    [supported.replace("per year", "per decade"), measurement, false],
    [supported.replace(" per year", ""), measurement, false],
    [supported.replace("2100", "2050"), measurement, false],
    [supported, measurement.replace("2100", "the end of the century"), false],
    [supported, measurement.replace("versus a scenario without HFC controls, ", ""), false],
  ]) {
    const value = { policy: MATERIAL_GROUNDING_POLICY, pairs: [{ ...pair, claimId: "unit-claim", evidenceId: "unit-proof",
      original: undefined, text: assertion, excerpt: proof }] };
    const result = validateEditorialGrounding(value, {
      plan: { claims: [{ claimId: "unit-claim", components: [assertion] }] },
      assessment: { claims: [{ claimId: "unit-claim", scope: "complete", gap: null,
        components: [{ text: assertion, proof: [{ evidenceId: "unit-proof", quote: proof, cell: null }] }] }] },
    });
    assert.equal(result.materialSupport.has("unit-claim"), expected, assertion);
  }
  console.log("SCIENTIFIC_UNIT_COVERAGE=PASS exact GtCO₂-equivalent, temporal and comparator controls");
}

{
  const observed = "The study estimates emissions of 14.0 Gg in 2023, higher than the reported emissions.";
  const unsupported = observed + " These observations suggest incomplete destruction compliance.";
  const source = { id: "original:measurements", url: "https://fixture.invalid/research", title: "Original study", author: null, publisher: "Fixture" };
  const excerpt = observed + " The treaty requires facilities to destroy emissions.";
  const verify = (text, quote, pieces) => {
    const pair = { claimId: "compliance", evidenceId: "observations", text, claimType: "FACT",
      propositionKind: "document_assertion", origin: null, source, excerpt: quote };
    const value = { policy: MATERIAL_GROUNDING_POLICY, pairs: [pair] };
    const plan = materializeEditorialMaterialPartition(value, { claims: [{ claimId: pair.claimId,
      internalCuts: pieces.slice(0, -1).map((_, index) => pieces.slice(0, index + 1).join("").length) }] });
    return validateEditorialGrounding(value, { plan, assessment: { claims: [{ claimId: pair.claimId, scope: "complete", gap: null,
      components: plan.claims[0].components.map(text => ({ text, proof: [{ evidenceId: pair.evidenceId, quote, cell: null }] })),
    }] } }).materialSupport.has(pair.claimId);
  };
  assert(verify(observed, excerpt, [observed]));
  assert(!verify(unsupported, excerpt, [unsupported]));
  assert(!verify(unsupported, excerpt, [observed + " These observations suggest incomplete ", "destruction compliance."]));
  const finding = "The tribunal found that the facility failed to comply with its destruction obligation.";
  assert(verify(finding, finding, [finding]));
  console.log("COMPLIANCE_FINDING_EVIDENCE=PASS discrepancy does not prove a compliance finding, including across an exact cut");
}

{
  const condition = "Assuming full global compliance with the agreement, the assessment projects that annual emissions would fall by 14.0 Gg in 2036 relative to a scenario without controls.";
  const conditionalSubject = "The assessment projects that full worldwide compliance with the agreement would cut annual emissions by 14.0 Gg in 2036 relative to a scenario without controls.";
  const source = { id: "original:projections", url: "https://fixture.invalid/projections", title: "Original assessment", author: null, publisher: "Fixture" };
  const actual = "The official audit confirmed full global compliance with the agreement.";
  const finding = "The official audit found that the facility violated its emissions obligation.";
  const verify = (text, excerpt, selected = excerpt, scope = "complete") => {
    const pair = { claimId: "projection", evidenceId: "verified", text, claimType: "FACT",
      propositionKind: "document_assertion", origin: { attributedEntity: null, referencedWork: source.url },
      source, excerpt };
    const input = { policy: MATERIAL_GROUNDING_POLICY, pairs: [pair] };
    const plan = materializeEditorialMaterialPartition(input, { claims: [{ claimId: pair.claimId, internalCuts: [] }] });
    return validateEditorialGrounding(input, { plan, assessment: { claims: [{
      claimId: pair.claimId, scope, gap: scope === "complete" ? null : "Incomplete support",
      components: [{ text, proof: [{ evidenceId: pair.evidenceId, quote: selected, cell: null }] }],
    }] } }).materialSupport.has(pair.claimId);
  };
  for (const [claim, proof, expected] of [
    [condition, condition, true],
    [conditionalSubject, condition, true],
    [conditionalSubject.replace("The assessment projects that full", "Full"), condition, true],
    [conditionalSubject.replace("would cut", "would not cut"), condition, false],
    [conditionalSubject.replace("full worldwide", "partial worldwide"), condition, false],
    [conditionalSubject.replace("full worldwide", "failure of full worldwide"), condition, false],
    [conditionalSubject.replace("full worldwide", "full regional"), condition, false],
    [conditionalSubject.replace("full worldwide", "worldwide"), condition, false],
    [conditionalSubject.replace(" relative to a scenario without controls", ""), condition, false],
    [conditionalSubject.replace("14.0", "14.9"), condition, false],
    [conditionalSubject.replace("2036", "2035"), condition, false],
    [conditionalSubject.replace("Gg", "Gt"), condition, false],
    [conditionalSubject.replace("full worldwide compliance with the agreement would cut", "the agreement cuts"), condition, false],
    ["Full global compliance with the agreement has already been achieved.", condition, false],
    ["All countries have already complied with the agreement.", condition, false],
    ["All countries are already in full compliance with the agreement.", condition, false],
    [condition + " Full global compliance has been achieved.", condition, false],
    [actual, condition, false],
    [actual, "In a hypothetical scenario, full global compliance has been achieved.", false],
    [actual, actual, true],
    [finding, condition, false],
    [finding, finding, true],
  ]) {
    assert.equal(verify(claim, proof), expected, claim);
  }
  const combinedPremise = "The assessment projects that a scenario combining full global compliance with the agreement and regional controls would cut annual emissions by 14.0 Gg in 2036 relative to a scenario without controls.";
  const combinedSource = condition + " The projected scenario also includes regional controls.";
  assert(verify(combinedPremise, combinedSource));
  assert(!verify(combinedPremise.replace("full global", "global"), combinedSource));
  assert(!verify(combinedPremise.replace("full global", "partial global"), combinedSource));
  assert(!verify(combinedPremise.replace("full global compliance with the agreement and ", ""), combinedSource));
  const comparisonOnly = "Annual emissions would fall by 14.0 Gg in 2036 relative to a scenario without controls.";
  assert(!verify(conditionalSubject, "Assuming full global compliance, the comparison follows. " + comparisonOnly, comparisonOnly));
  assert(!verify(conditionalSubject, condition, condition, "uncertain"));
  const projection = "Full worldwide compliance with the agreement would cut annual emissions by 14.0 Gg in 2036. ";
  const comparator = "The projection is relative to a scenario without controls.";
  const quotedPremise = "Assuming full global compliance with the agreement, the assessment projects that annual emissions would fall by 14.0 Gg in 2036. ";
  const text = projection + comparator;
  const pair = { claimId: "compound-projection", evidenceId: "verified-comparison", text, claimType: "FACT",
    propositionKind: "document_assertion", origin: { attributedEntity: null, referencedWork: source.url },
    source, excerpt: quotedPremise + comparator };
  const input = { policy: MATERIAL_GROUNDING_POLICY, pairs: [pair] };
  const plan = materializeEditorialMaterialPartition(input, { claims: [{ claimId: pair.claimId, internalCuts: [projection.length] }] });
  const assessment = { claims: [{ claimId: pair.claimId, scope: "complete", gap: null,
    components: plan.claims[0].components.map((text, index) => ({ text, proof: [{
      evidenceId: pair.evidenceId, quote: index === 0 ? quotedPremise : comparator, cell: null,
    }] })) }] };
  assert(validateEditorialGrounding(input, { plan, assessment }).materialSupport.has(pair.claimId));
  assessment.claims[0].components[0].proof[0].quote = comparator;
  assert(!validateEditorialGrounding(input, { plan, assessment }).materialSupport.has(pair.claimId));
  console.log("SCIENTIFIC_CONDITIONAL_PARAPHRASE=PASS modal premise bound to selected evidence, scope, comparison and actual-compliance separation");
}

{
  const { executeCreatorScriptBuildEditorialProposalProvider } = await jiti.import("../lib/creator/creatorScriptBuildProviders.server.ts");
  const report = { sourceId: "report", url: "https://fixture.invalid/report", title: "Assessment", adapterId: "web",
    mediaKind: "document", sourceMetadata: {}, publisher: "Fixture", author: null };
  const eligible = { ...report, sourceId: "first-party", url: "https://fixture.invalid/study",
    title: "Original Study", sourceMetadata: { provenanceKind: "original_academic_paper", provenanceVerified: true } };
  const candidateSpans = [report, eligible].map(source => ({ sourceId: source.sourceId, spanId: source.sourceId + "-passage",
    text: "The work projects a value of 14.0 Gg in 2100 under its stated assumptions.", evidenceSpecificity: "concrete_observation" }));
  const value = { version: "0.19E2A-editorial-request-v1", topic: "Verified projection", creatorProfile: {},
    sources: [report, eligible], sourceResearchPurposes: {}, candidateSpans,
    verifiedEvidenceInventory: candidateSpans.map(({ spanId }) => ({ spanId, requiredSpanIds: [] })) };
  async function execute(source, propositionKind, adjudicatedKind) {
    const calls = [];
    const claim = { text: candidateSpans[0].text, claimType: "FACT", propositionKind,
      origin: { attributedEntity: null, referencedWork: source.url } };
    const result = executeCreatorScriptBuildEditorialProposalProvider({ ownerId: "fixture-owner", projectId: "fixture-project", value,
      recovery: { runStep: (_step, closure) => closure("fixture-origin") },
      runJson: async request => {
        calls.push(request.schemaName);
        assert.deepEqual(request.user.originatingResearchSourceIds, [eligible.sourceId]);
        if (request.schemaName === "creator_script_build_editorial_proposal") {
          return { items: [{ claim, supportingEvidence: { spanId: source.sourceId + "-passage", contextNote: null }, evidenceSelections: [] }],
            unresolvedTopics: [{ topic: "Historical measurement", reason: "No admitted historical source passage" }] };
        }
        assert.equal(request.schemaName, "creator_script_build_claim_origin_adjudication");
        return { claims: [{ claimId: request.user.claims[0].claimId, propositionKind: adjudicatedKind, origin: claim.origin }] };
      },
    });
    try {
      return await result;
    } finally {
      assert.equal(calls.length, 2, "classification rejection must not dispatch another provider request");
    }
  }
  await assert.rejects(execute(report, "original_research_result", "original_research_result"),
    /CREATOR_SCRIPT_BUILD_VERIFIED_RESEARCH_ORIGIN_REQUIRED/u);
  const corrected = await execute(report, "original_research_result", "document_assertion");
  assert.equal(corrected.proposal.items[0].claim.propositionKind, "document_assertion");
  assert.equal(corrected.proposal.items[0].claim.origin.referencedWork, report.url);
  assert.equal(corrected.proposal.items[0].claim.text, candidateSpans[0].text);
  await assert.rejects(execute(report, "document_assertion", "original_research_result"),
    /CREATOR_SCRIPT_BUILD_VERIFIED_RESEARCH_ORIGIN_REQUIRED/u);
  assert.equal((await execute(eligible, "original_research_result", "original_research_result"))
    .proposal.items[0].claim.propositionKind, "original_research_result");
  console.log("VERIFIED_RESEARCH_ORIGIN=PASS same-work assessment supported, unrelated attestation cannot qualify it");
}

{
  const { createCreatorResearchIntentFromBrief, readRequiredOriginalSourceBlockPlans } =
    await jiti.import("../lib/research/creatorResearchIntent.ts");
  const selections = (first, second) => createCreatorResearchIntentFromBrief([
    "Explain the historical record and independent outcomes.",
    ...[first, second].flatMap((count, index) => {
      const url = `https://fixture.invalid/report-${index}`;
      const blocks = Array.from({ length: count }, (_, offset) => `${offset * 10}-${offset * 10 + 8}`).join(",");
      return [`Required original source: ${url}`, `Original-source blocks <${url}> ${"a".repeat(64)} ${blocks}`];
    }),
  ].join("\n"));
  assert.equal(readRequiredOriginalSourceBlockPlans(selections(6, 5)).flatMap(row => row.blockLocators).length, 11);
  assert.equal(readRequiredOriginalSourceBlockPlans(selections(6, 6)).flatMap(row => row.blockLocators).length, 12);
  assert.equal(readRequiredOriginalSourceBlockPlans(selections(8, 4)).flatMap(row => row.blockLocators).length, 12);
  assert.equal(readRequiredOriginalSourceBlockPlans(selections(6, 7)).flatMap(row => row.blockLocators).length, 13);
  assert.equal(readRequiredOriginalSourceBlockPlans(selections(8, 5)).flatMap(row => row.blockLocators).length, 13);
  assert.throws(() => readRequiredOriginalSourceBlockPlans(selections(9, 1)), /REQUIRED_ORIGINAL_SOURCE_BLOCK_LIMIT/u);
  console.log("REQUIRED_ORIGINAL_SOURCE_INVENTORY=PASS bounded expanded selection, excess aggregate and per-document selections rejected");
}

const words = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(" ");
const context = { version: "0.10H-2H", sourceVersion: "0.10H-2E", editorialConstitution: "Preserve evidence.", readiness: { status: "ready", editorialReadinessScore: 100, reviewReasons: [] }, claims: [{ claimId: "claim-old", claimType: "FACT", text: "Existing claim.", supportingEvidenceIds: ["e-old"], counterEvidenceIds: [], contextualEvidenceIds: [] }], evidence: [{ evidenceId: "e-old", sourceId: "source-old", excerpt: "Existing evidence remains unchanged.", contextNote: null, locator: { section: null, page: null, timecodeStartSec: null, timecodeEndSec: null } }], sources: [{ sourceId: "source-old", title: "Existing", url: "https://existing.test/record", publisher: "Archive", author: null, publishedAt: null, directness: "primary", reviewStatus: "usable" }] };
const script = createCreatorScript({ title: "Synthetic acceptance", sections: [{ id: "opening", kind: "opening", heading: "Opening", text: words("open", 120), claimIds: ["claim-old"], evidenceReviewRequired: false }, ...[1, 2, 3].map((number) => ({ id: `body-${number}`, kind: "body", heading: `Body ${number}`, text: words(`body${number}-`, 320), claimIds: ["claim-old"], evidenceReviewRequired: false })), { id: "conclusion", kind: "conclusion", heading: "Conclusion", text: words("end", 120), claimIds: [], evidenceReviewRequired: false }], targetDurationSec: 525, strategyFingerprint: "synthetic-stage-4b", grounding: { context }, generatedAt: "2026-10-19T00:00:00.000Z", updatedAt: "2026-10-19T00:00:00.000Z" });
const scenes = Array.from({ length: 36 }, (_, index) => ({ id: `scene-${index + 1}`, narration: `Scene ${index + 1}` }));
const baselineDigest = createHash("sha256").update(JSON.stringify({ script, scenes })).digest("hex");
const evidence = { evidenceId: "e-controlled", sourceId: source.sourceId, excerpt: passage, contextNote: "Bounded finding.", locator: { section: "exa-highlight:1", page: null, timecodeStartSec: null, timecodeEndSec: null } };
const claim = { claimId: "claim-controlled", claimType: "RESEARCH_FINDING", text: "The controlled source reports an association without proving causation.", propositionKind: "original_research_result", origin: { attributedEntity: "Research Team", referencedWork: source.url }, supportingEvidenceIds: [evidence.evidenceId], counterEvidenceIds: [], contextualEvidenceIds: [] };
const verifiedEvidence = [{ sourceId: source.sourceId, excerpt: passage, locator: evidence.locator, passageDigest: createHash("sha256").update(passage).digest("hex"), authority: "exa-source-highlight-v1" }];
const sections = script.sections.map((section) => ({ ...section, text: `${section.text} refined`, claimIds: section.id === "body-1" ? ["claim-old", claim.claimId] : section.claimIds, lineage: { sourceSectionIds: [section.id] } }));
const usage = (requestId) => ({ requestId, inputTokens: 10, outputTokens: 10, estimatedCostUsd: 0.01, reportedCostUsd: 0.01 });
const authorization = { executionKind: "mock", allowLiveProviders: false, approvedMaxCostUsd: 1, approvedMaxExaRequests: 1, approvedMaxOpenAiRequests: 3, approvedMaxOutputTokensPerRequest: 500 };
const acquireFixture = async ({ source: requestedSource, authority }) => ({ document: { sourceId: requestedSource.sourceId, url: requestedSource.url, content: documentText, acquisition: "trusted_fixture", authority, expectedSha256: createHash("sha256").update(documentText).digest("hex") }, provenance: { sourceId: requestedSource.sourceId, requestedUrl: requestedSource.url, finalUrl: requestedSource.url, redirectChain: [], acquiredAt: "2026-10-19T12:00:00.000Z", contentType: "text/plain", byteLength: Buffer.byteLength(documentText), sha256: createHash("sha256").update(documentText).digest("hex"), transport: "pinned_https" } });
const providers = (overrides = {}) => registerCreatorScriptAcceptanceMockProviders({
  research: async () => ({ value: { sources: [source], verifiedEvidence }, usage: usage("exa-1") }),
  rewrite: async () => ({ value: { sections, addedClaims: [claim], addedEvidence: [evidence], goalResults: [] }, usage: usage("openai-rewrite") }),
  verifyClaims: async () => ({ value: [{ claimId: claim.claimId, status: "supported", evidenceIds: [evidence.evidenceId], summary: "Exact source passage supports the bounded claim." }], usage: usage("openai-claims") }),
  assessGoals: async ({ after }) => ({ value: [{ goalId: "goal-1-dummy", status: "satisfied", sectionIds: [after.sections[1].id], summary: "Changed." }], usage: usage("openai-goals") }),
  ...overrides,
});
const instruction = "Improve the script structure with documented evidence.";
const run = (overrides = {}) => runCreatorScriptControlledLiveAcceptance({ syntheticProjectId: "synthetic-acceptance-stage-4b1", script, scenes, instruction, language: "en", authorization, authorities: { [source.sourceId]: "original_research" }, providers: providers(), acquireDocument: acquireFixture, estimatedCostsUsd: { exa: 0.01, openai: 0.01 }, ...overrides });
const defaultBlocked = await run({ authorization: undefined });
assert.equal(defaultBlocked.status, "BLOCKED");
assert.equal(defaultBlocked.diagnostic, "CREATOR_REFINEMENT_LIVE_AUTHORIZATION_REQUIRED");
assert.deepEqual(defaultBlocked.budget.requestCounts, { exa: 0, openai: 0 });
let accidentallyInvoked = false;
const unregisteredCallbacks = { ...providers({ research: async () => { accidentallyInvoked = true; throw new Error("MUST_NOT_CALL_PROVIDER"); } }) };
const untrustedMock = await run({ providers: unregisteredCallbacks });
assert.equal(untrustedMock.status, "BLOCKED");
assert.equal(untrustedMock.diagnostic, "CREATOR_REFINEMENT_MOCK_PROVIDER_UNTRUSTED");
assert.equal(accidentallyInvoked, false);
const requestedLiveWithoutFactory = await run({ authorization: { executionKind: "live", allowLiveProviders: true, approvedMaxCostUsd: 1, approvedMaxExaRequests: 1, approvedMaxOpenAiRequests: 3, approvedMaxOutputTokensPerRequest: 500 } });
assert.equal(requestedLiveWithoutFactory.status, "BLOCKED");
assert.equal(requestedLiveWithoutFactory.diagnostic, "CREATOR_REFINEMENT_LIVE_ADAPTER_NOT_APPROVED");
assert.deepEqual(requestedLiveWithoutFactory.budget.requestCounts, { exa: 0, openai: 0 });

// Derive real goal IDs by letting the provider echo the runner request's goals is not part of
// the acceptance-provider surface, so use the deterministic planner contract.
const { createCreatorScriptRewriteGoalPlan } = await import("../lib/creator/creatorScriptEditorialRewrite.ts");
const goalResults = createCreatorScriptRewriteGoalPlan(instruction).map((goal) => ({ goalId: goal.goalId, status: "satisfied", sectionIds: ["body-1"], summary: `Independent ${goal.kind} assessment passed.` }));
const validProviders = providers({ assessGoals: async () => ({ value: goalResults, usage: usage("openai-goals") }) });
const accepted = await run({ providers: validProviders });
assert.equal(accepted.status, "REVIEW_REQUIRED", JSON.stringify(accepted));
assert.ok(accepted.preview);
assert.equal(accepted.claimAuthority.every((item) => item.status === "accepted"), true);
assert.equal(accepted.zeroWriteProof.unchanged, true);
assert.equal(accepted.zeroWriteProof.beforeSha256, baselineDigest);
assert.equal(accepted.traces.every((trace) => trace.timingKind === "actual_runtime"), true);
assert.deepEqual(accepted.budget.requestCounts, { exa: 1, openai: 3 });
assert.ok(accepted.warnings.includes("NO_APPLY_PATH"));

const fabricated = await run({ providers: providers({ rewrite: async () => ({ value: { sections, addedClaims: [claim], addedEvidence: [{ ...evidence, excerpt: "A fabricated passage that is absent from the independently acquired source document." }], goalResults: [] }, usage: usage("openai-rewrite") }), assessGoals: async () => ({ value: goalResults, usage: usage("openai-goals") }) }) });
assert.equal(fabricated.status, "BLOCKED");
assert.equal(fabricated.preview, null);
assert.equal(fabricated.zeroWriteProof.unchanged, true);

const emptySemantic = await run({ providers: providers({ verifyClaims: async () => ({ value: [{ claimId: claim.claimId, status: "supported", evidenceIds: [], summary: "Unsupported declaration." }], usage: usage("openai-claims") }), assessGoals: async () => ({ value: goalResults, usage: usage("openai-goals") }) }) });
assert.equal(emptySemantic.status, "BLOCKED");
assert.equal(emptySemantic.zeroWriteProof.unchanged, true);

const contradicted = await run({ providers: providers({ verifyClaims: async () => ({ value: [{ claimId: claim.claimId, status: "contradicted", evidenceIds: [evidence.evidenceId], summary: "The source contradicts this claim." }], usage: usage("openai-claims") }) }) });
assert.equal(contradicted.status, "BLOCKED");

const missingProvenance = await run({ authorities: {} });
assert.equal(missingProvenance.status, "BLOCKED");
assert.equal(missingProvenance.diagnostic, "CREATOR_REFINEMENT_SOURCE_AUTHORITY_MISSING");

const redirectMismatch = await run({ acquireDocument: async ({ source: requestedSource, authority }) => ({ ...(await acquireFixture({ source: requestedSource, authority })), document: { ...(await acquireFixture({ source: requestedSource, authority })).document, url: "https://redirected.example.test/paper" } }) });
assert.equal(redirectMismatch.status, "BLOCKED");
assert.equal(redirectMismatch.zeroWriteProof.unchanged, true);

const malformed = await run({ providers: providers({ rewrite: async () => ({ value: { sections: [], addedClaims: [], addedEvidence: [], goalResults: [] }, usage: usage("openai-rewrite") }) }) });
assert.equal(malformed.status, "BLOCKED");

const overBudget = await run({ authorization: { ...authorization, approvedMaxCostUsd: 0.005 } });
assert.equal(overBudget.status, "BLOCKED");
assert.equal(overBudget.budget.requestCounts.exa, 0);

const interrupted = await run({ providers: providers({ research: async () => { throw new Error("PROVIDER_REQUEST_ABORT_INTERRUPTED"); } }) });
assert.equal(interrupted.status, "BLOCKED");
assert.equal(interrupted.traces[0].outcome, "interrupted");
assert.equal(interrupted.zeroWriteProof.unchanged, true);

const slow = await run({ stageTimeoutMs: 5, providers: providers({ research: async ({ signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("PROVIDER_TIMEOUT")), { once: true })) }) });
assert.equal(slow.status, "BLOCKED");
assert.equal(slow.traces[0].outcome, "timed_out");
let delayedProviderResolved = false;
const ignoresAbort = await run({ stageTimeoutMs: 5, providers: providers({
  research: async () => new Promise((resolve) => setTimeout(() => {
    delayedProviderResolved = true;
    resolve({ value: { sources: [source], verifiedEvidence }, usage: usage("late-exa") });
  }, 25)),
}) });
assert.equal(ignoresAbort.status, "BLOCKED");
assert.equal(ignoresAbort.preview, null);
assert.equal(ignoresAbort.traces[0].outcome, "timed_out");
assert.equal(ignoresAbort.zeroWriteProof.unchanged, true);
await new Promise((resolve) => setTimeout(resolve, 35));
assert.equal(delayedProviderResolved, true, "Provider may physically resolve late but must not be accepted");
let delayedAcquisitionResolved = false;
const ignoresSourceAbort = await run({ stageTimeoutMs: 5, providers: validProviders,
  acquireDocument: async ({ source: requestedSource, authority, signal }) => {
    assert.ok(signal);
    await new Promise((resolve) => setTimeout(resolve, 25));
    delayedAcquisitionResolved = true;
    return acquireFixture({ source: requestedSource, authority });
  } });
assert.equal(ignoresSourceAbort.status, "BLOCKED");
assert.equal(ignoresSourceAbort.preview, null);
assert.equal(ignoresSourceAbort.traces[0].outcome, "timed_out");
await new Promise((resolve) => setTimeout(resolve, 35));
assert.equal(delayedAcquisitionResolved, true);
assert.equal(ignoresSourceAbort.zeroWriteProof.unchanged, true);

const longScript = createCreatorScript({ ...script, targetDurationSec: 900, sections: script.sections.map((section, index) => ({ ...section, text: words(`long-${index}-`, index > 0 && index < 4 ? 600 : 180) })) });
assert.equal(longScript.targetDurationSec, 900, "runner preserves project-configurable 15-minute duration; no fixed 600-second authority exists");
assert.deepEqual(script.sections.length, 5);
assert.deepEqual(scenes.length, 36);
assert.equal(createHash("sha256").update(JSON.stringify({ script, scenes })).digest("hex"), baselineDigest);
if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
else process.env.NODE_ENV = previousNodeEnv;
console.log("STAGE_4B1_CONTROLLED_LIVE_ACCEPTANCE_HARNESS=PASS");

{
  const { executeCreatorScriptBuildEditorialProposalProvider } = await jiti.import("../lib/creator/creatorScriptBuildProviders.server.ts");
  const source = { sourceId: "capacity-source", url: "https://fixture.invalid/capacity", title: "Capacity fixture",
    adapterId: "web", mediaKind: "document", sourceMetadata: {} };
  const candidateSpans = Array.from({ length: 12 }, (_, index) => ({ sourceId: source.sourceId,
    spanId: "capacity-span-" + index, text: "Separate capacity-control passage " + index }));
  const selection = span => ({ spanId: span.spanId, stance: "supports", contextNote: null });
  const makeItem = (n, [first, ...evidenceSelections]) => ({ claim: { text: "Independent synthetic finding " + n,
    claimType: "FACT", propositionKind: "document_assertion", origin: { attributedEntity: null, referencedWork: source.url } },
    supportingEvidence: { spanId: first.spanId, contextNote: first.contextNote }, evidenceSelections });
  const items = Array.from({ length: 30 }, (_, index) => makeItem(index, candidateSpans.slice(0, 3).map(selection)));
  const calls = [];
  let schema;
  const execute = response => executeCreatorScriptBuildEditorialProposalProvider({
    ownerId: "offline-owner", projectId: "offline-project",
    value: { topic: "token=do-not-retain", creatorProfile: {}, sources: [source], sourceResearchPurposes: {},
      candidateSpans, verifiedEvidenceInventory: candidateSpans.map(({spanId}) => ({spanId, requiredSpanIds: []})) },
    recovery: { runStep: (_step, perform) => perform("isolated-capacity-fixture") },
    runJson: async request => {
      calls.push(request.schemaName);
      if (request.schemaName === "creator_script_build_editorial_proposal") {
        schema = request.schema;
        return { items: response, unresolvedTopics: [] };
      }
      return { claims: request.user.claims.map(({claimId, propositionKind, origin}) => ({claimId, propositionKind, origin})) };
    },
  });
  const duplicate = structuredClone(items);
  duplicate[0].evidenceSelections.push(selection(candidateSpans[0]));
  const result = await execute(duplicate);
  assert.equal(result.proposal.items.length, 30);
  assert.equal(result.proposal.items.reduce((count, row) => count + row.evidenceSelections.length, 0), 90);
  assert.deepEqual(result.proposal.items[0].evidenceSelections, result.proposal.items[1].evidenceSelections);
  assert.equal(result.proposal.items[0].evidenceSelections.length, 3);
  assert.equal(calls.pop(), "creator_script_build_claim_origin_adjudication");
  const excessive = structuredClone(items);
  excessive[29].evidenceSelections.push(selection(candidateSpans[3]));
  await assert.rejects(execute(excessive), error => {
    assert.equal(error.code, "CREATOR_SCRIPT_BUILD_EDITORIAL_PROPOSAL_CAPACITY_EXCEEDED");
    assert.equal(error.diagnostics.exceeded, "evidence");
    assert.equal(error.diagnostics.canonicalItemCount, 30);
    assert.equal(error.diagnostics.evidenceSelectionCount, 91);
    assert.equal(error.diagnostics.rawEvidenceSelectionCount, 91);
    assert.equal(error.diagnostics.tableUnitSelectionCount, 0);
    assert.equal(error.diagnostics.firstItemOverflow, null);
    assert.equal(JSON.parse(error.diagnostics.firstEvidenceOverflow).proposalItemIndex, 29);
    assert.match(error.diagnostics.topicSha256, /^[a-f0-9]{64}$/u);
    assert.doesNotMatch(JSON.stringify(error.diagnostics), /do-not-retain/u);
    return true;
  });
  assert(calls.every(name => name === "creator_script_build_editorial_proposal"));
  const Ajv = (await import("ajv")).default;
  const validate = new Ajv().compile(schema);
  const wire = (...rows) => ({ items: rows, unresolvedTopics: [] });
  const original = items[0];
  assert(validate(wire(original)));
  const { supportingEvidence, ...legacyMissing } = original;
  assert(!validate(wire({ ...legacyMissing, evidenceSelections: [] })));
  const missing = { ...original, supportingEvidence: null, evidenceSelections: [
    { ...supportingEvidence, stance: "contextualizes" },
  ] };
  assert(!validate(wire(missing)));
  await assert.rejects(execute([missing]), error =>
    error.code === "CREATOR_SCRIPT_BUILD_VERIFIED_PROPOSAL_EVIDENCE_INVALID" &&
    error.diagnostics.proposalItemIndex === 0 && error.retryability === "NON_RETRYABLE");
  const invented = { ...original, supportingEvidence: { ...supportingEvidence, spanId: "not-in-catalog" } };
  assert(!validate(wire(invented)));
  await assert.rejects(execute([invented]), /CREATOR_SCRIPT_BUILD_EDITORIAL_PROPOSAL_INVALID/u);
  const wrongOrigin = { ...original, claim: { ...original.claim, origin: { ...original.claim.origin,
    referencedWork: "https://fixture.invalid/other" } } };
  // Source-bound Structured Outputs reject a mismatched work before the adapter.
  assert(!validate(wire(wrongOrigin)));
  await assert.rejects(execute([wrongOrigin]), /CREATOR_SCRIPT_BUILD_VERIFIED_PROPOSAL_EVIDENCE_INVALID/u);
  for (const propositionKind of ["document_assertion", "original_research_result"]) {
    const unidentifiedWork = { ...original, claim: { ...original.claim, propositionKind,
      origin: { attributedEntity: null, referencedWork: null } } };
    assert(!validate(wire(unidentifiedWork)));
    const eventCount = calls.length;
    await assert.rejects(execute([unidentifiedWork]), error =>
      error.code === "CREATOR_SCRIPT_BUILD_VERIFIED_PROPOSAL_EVIDENCE_INVALID" &&
      error.diagnostics.proposalItemIndex === 0 && error.retryability === "NON_RETRYABLE");
    assert.deepEqual(calls.slice(eventCount), ["creator_script_build_editorial_proposal"]);
    const namedWork = { ...unidentifiedWork, claim: { ...unidentifiedWork.claim, origin: original.claim.origin } };
    assert(validate(wire(namedWork)));
  }
  const analysis = { ...original, claim: { ...original.claim, claimType: "EDITORIAL_INFERENCE",
    propositionKind: "editorial_inference", origin: { attributedEntity: null, referencedWork: null } } };
  assert(validate(wire(analysis)));
  assert(!validate(wire({ ...analysis, supportingEvidence: null })));
  const hypothetical = { ...analysis, supportingEvidence: null, evidenceSelections: [],
    claim: { ...analysis.claim, claimType: "THOUGHT_EXPERIMENT", text: "Imagine a purely hypothetical world without ozone." } };
  assert(validate(wire(original, hypothetical)));
  const admittedHypothesis = await execute([original, hypothetical]);
  assert.equal(admittedHypothesis.proposal.items[1].claim.text, hypothetical.claim.text);
  assert.deepEqual(admittedHypothesis.proposal.items[1].evidenceSelections, []);
  const disguised = { ...hypothetical, claim: { ...hypothetical.claim, propositionKind: "document_assertion" } };
  assert(!validate(wire(original, disguised)));
  await assert.rejects(execute([original, disguised]), /CREATOR_SCRIPT_BUILD_VERIFIED_PROPOSAL_EVIDENCE_INVALID/u);
  const overLocal = { ...original, evidenceSelections: candidateSpans.map(selection) };
  assert(!validate(wire(overLocal)));
  await assert.rejects(execute([overLocal]), /CREATOR_SCRIPT_BUILD_EDITORIAL_PROPOSAL_INVALID/u);
  console.log("EDITORIAL_REQUIRED_SUPPORT=PASS strict schema and adapter, analysis, thought experiments, span and required-work rejection");
  console.log("EDITORIAL_CAPACITY=PASS one canonical unit, normalized local duplicates, 30/90 admitted, 30/91 rejected before adjudication");
}
