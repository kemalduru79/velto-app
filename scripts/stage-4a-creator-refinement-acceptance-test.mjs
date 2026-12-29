import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createJiti } from "jiti";
import { createCreatorScript, getCreatorScriptDurationContractForScript } from "../lib/creator/creatorScript.ts";
import { attachCreatorProjectState, buildCreatorProjectState, readCreatorProjectState } from "../lib/creator/projectState.ts";
import { createCreatorScriptRefinementAcceptanceObserver } from "../lib/creator/creatorScriptRefinementAcceptance.ts";
import { assessOriginalSourceClaimAuthority, readOriginalSourceHtmlBlocks, verifyOriginalSourceEvidence } from "../lib/research/originalSourceEvidence.ts";

const words = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(" ");
const source = { sourceId: "academic:paper-1", adapterId: "academic", mediaKind: "paper", externalId: "paper-1", title: "Original paper", url: "https://research.test/paper-1", publisher: "Research Press", author: "A. Author", publishedAt: "2026-01-01", language: "en", summary: "Discovery summary only.", thumbnailUrl: null, durationSec: null, metrics: {}, sourceMetadata: {} };
const passage = "The controlled trial observed a modest association, but it did not establish causation.";
const secondPassage = "A second independently verified passage reports that the sample was intentionally narrow.";
const documentContent = `Abstract\n${passage}\nLimitations\n${secondPassage}`;
const document = { sourceId: source.sourceId, url: source.url, content: documentContent, acquisition: "trusted_fixture", authority: "original_research", expectedSha256: createHash("sha256").update(documentContent).digest("hex") };
const evidence = [{ evidenceId: "evidence-original", sourceId: source.sourceId, excerpt: passage, contextNote: null, locator: { section: "results", page: 4, timecodeStartSec: null, timecodeEndSec: null } }];
const secondEvidence = { evidenceId: "evidence-second", sourceId: source.sourceId, excerpt: secondPassage, contextNote: null, locator: { section: "limitations", page: 5, timecodeStartSec: null, timecodeEndSec: null } };
const verified = verifyOriginalSourceEvidence({ source, evidence: evidence[0], document });
const secondVerified = verifyOriginalSourceEvidence({ source, evidence: secondEvidence, document });
const reviewRequired = verifyOriginalSourceEvidence({ source, evidence: evidence[0], document: { ...document, acquisition: "human_review_required" } });
const unknownAuthority = verifyOriginalSourceEvidence({ source, evidence: evidence[0], document: { ...document, authority: "unknown" } });
assert.equal(verified.state, "source_verified");
assert.equal(documentContent.slice(verified.locator.start, verified.locator.end), passage);
assert.equal(secondVerified.state, "source_verified", "multiple passages in one document are independently verified");
const htmlExcerpt = "The projection kept CO₂ emissions at 5.6 Gt yr⁻¹ in 2100 and warming below 0.4 °C.";
const htmlParagraph = "<p>The projection kept CO<sub>2</sub> emissions at 5.6 Gt yr<sup>-1</sup> in 2100 and warming below 0.4 &deg;C.</p>";
const html = `<!doctype html><title>Report</title>${htmlParagraph}`;
const htmlDocument = (content) => ({ ...document, content, acquisition: "trusted_fetch", contentType: "text/html; charset=utf-8", expectedSha256: createHash("sha256").update(content).digest("hex") });
const htmlEvidence = { ...evidence[0], excerpt: htmlExcerpt };
const verifyHtml = (content, candidate = htmlEvidence, htmlBlock) => verifyOriginalSourceEvidence({
  source, evidence: candidate, document: htmlDocument(content), ...(htmlBlock ? { htmlBlock } : {}),
});
const htmlVerified = verifyHtml(html);
assert.equal(htmlVerified.state, "source_verified");
assert.equal(html.slice(htmlVerified.locator.start, htmlVerified.locator.end), htmlParagraph);
assert.equal(htmlVerified.htmlProjection.blockTextSha256, createHash("sha256").update(htmlExcerpt).digest("hex"));
assert.equal(htmlVerified.htmlProjection.textRange.end, htmlExcerpt.length);
assert.equal(verifyHtml(html, { ...htmlEvidence, excerpt: htmlExcerpt.replace("5.6", "6.5") }).state, "rejected");
assert.equal(verifyHtml(html, { ...htmlEvidence, excerpt: htmlExcerpt.replace("yr⁻¹", "yr¹") }).state, "rejected");
assert.equal(verifyHtml(html, { ...htmlEvidence, excerpt: htmlExcerpt.replace("°C", "°F") }).state, "rejected");
assert.equal(verifyHtml(html, { ...htmlEvidence, sourceId: "wrong-source" }).reason, "EVIDENCE_SOURCE_IDENTITY_MISMATCH");
assert.equal(verifyHtml(html, htmlEvidence, { ...htmlVerified.locator, end: htmlVerified.locator.end - 1 }).state, "rejected");
assert.equal(verifyOriginalSourceEvidence({ source, evidence: htmlEvidence, document: { ...htmlDocument(html), content: html.replace("5.6", "6.5") } }).reason, "SOURCE_DOCUMENT_FINGERPRINT_MISMATCH");
assert.equal(verifyOriginalSourceEvidence({ source, evidence: htmlEvidence, document: { ...htmlDocument(html), expectedSha256: undefined } }).state, "rejected");
for (const container of ["script", "style", "template", "textarea", "noscript"]) {
  assert.equal(verifyHtml(`<${container}>${htmlParagraph}</${container}>`).state, "rejected", container);
}
assert.equal(verifyHtml(`<!-- ${htmlParagraph} -->`).state, "rejected");
assert.equal(verifyHtml(`<section hidden>${htmlParagraph}</section>`).state, "rejected");
assert.equal(verifyHtml(htmlParagraph.replace(" and warming", "</p><p>and warming")).state, "rejected");
assert.equal(verifyHtml(html + htmlParagraph).state, "requires_review");
assert.equal(verifyHtml(html + htmlParagraph, htmlEvidence, htmlVerified.locator).state, "source_verified");
assert.deepEqual(readOriginalSourceHtmlBlocks({ ...htmlDocument(html), contentType: "application/pdf" }), []);
const tamperedProjection = { ...htmlVerified, htmlProjection: { ...htmlVerified.htmlProjection, blockTextSha256: "0".repeat(64) } };
const htmlClaim = { claimId: "html-claim", claimType: "FACT", text: htmlExcerpt, supportingEvidenceIds: [htmlEvidence.evidenceId] };
const assessHtml = fidelity => assessOriginalSourceClaimAuthority({
  claim: htmlClaim, evidence: [htmlEvidence], sources: [source], fidelity: [fidelity],
  semanticAssessment: { status: "supported", evidenceIds: [htmlEvidence.evidenceId] },
});
assert.equal(assessHtml(htmlVerified).status, "accepted");
assert.equal(assessHtml(tamperedProjection).reason, "ORIGINAL_SOURCE_EVIDENCE_BINDING_INVALID");
assert.equal(assessHtml({ ...htmlVerified, locator: { ...htmlVerified.locator, start: 0 } }).reason, "ORIGINAL_SOURCE_EVIDENCE_BINDING_INVALID");

const fabricatedEvidence = { ...evidence[0], evidenceId: "evidence-fabricated", excerpt: "A fabricated passage that does not occur in the original source document." };
assert.equal(verifyOriginalSourceEvidence({ source, evidence: fabricatedEvidence, document }).state, "rejected");
assert.equal(verifyOriginalSourceEvidence({ source, evidence: evidence[0], document: { ...document, sourceId: "wrong-source" } }).state, "rejected");
assert.equal(verifyOriginalSourceEvidence({ source, evidence: evidence[0] }).state, "provider_extracted");
assert.equal(reviewRequired.state, "requires_review");
assert.equal(verifyOriginalSourceEvidence({ source, evidence: evidence[0], document: { ...document, content: documentContent.replace("modest association", "strong association") } }).state, "rejected");
const factualClaim = { claimId: "claim-supported", claimType: "RESEARCH_FINDING", text: "The controlled trial observed a modest association without establishing causation.", propositionKind: "original_research_result", origin: { attributedEntity: "A. Author", referencedWork: source.url }, supportingEvidenceIds: ["evidence-original"] };
const originalSource = { ...source, sourceMetadata: { provenanceVerified: true, provenanceKind: "original_academic_paper" } };
const supportedAssessment = { status: "supported", evidenceIds: ["evidence-original"] };
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [originalSource], fidelity: [verified], semanticAssessment: supportedAssessment }).status, "accepted");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [originalSource], fidelity: [verified], semanticAssessment: { status: "contradicted", evidenceIds: ["evidence-original"] } }).reason, "CLAIM_CONTRADICTED");
assert.equal(assessOriginalSourceClaimAuthority({ claim: { ...factualClaim, text: "The trial proved a large causal effect." }, evidence, sources: [originalSource], fidelity: [verified], semanticAssessment: { status: "unsupported", evidenceIds: ["evidence-original"] } }).reason, "CLAIM_NOT_SUBSTANTIVELY_SUPPORTED");
assert.equal(assessOriginalSourceClaimAuthority({ claim: { ...factualClaim, text: "The trial included 100 participants." }, evidence, sources: [originalSource], fidelity: [verified], semanticAssessment: { status: "unsupported", evidenceIds: ["evidence-original"] } }).status, "rejected", "numeric overlap cannot replace semantic support");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [source], fidelity: [unknownAuthority], semanticAssessment: supportedAssessment }).reason, "ORIGINAL_RESEARCH_PROVENANCE_REQUIRED", "provider-declared source metadata cannot establish original-source authority");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence: [...evidence, evidence[0]], sources: [originalSource], fidelity: [verified], semanticAssessment: supportedAssessment }).reason, "EVIDENCE_ID_DUPLICATE");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [], fidelity: [verified], semanticAssessment: supportedAssessment }).reason, "SOURCE_PROVENANCE_MISSING");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [originalSource], fidelity: [reviewRequired], semanticAssessment: supportedAssessment }).status, "requires_review");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [originalSource], fidelity: [verifyOriginalSourceEvidence({ source, evidence: evidence[0] })], semanticAssessment: supportedAssessment }).status, "requires_review", "provider-extracted material remains review-required");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [originalSource], fidelity: [verified], semanticAssessment: { status: "supported", evidenceIds: [] } }).reason, "CLAIM_NOT_SUBSTANTIVELY_SUPPORTED", "supported with empty evidence IDs fails closed");
assert.equal(assessOriginalSourceClaimAuthority({ claim: { ...factualClaim, supportingEvidenceIds: [fabricatedEvidence.evidenceId] }, evidence: [fabricatedEvidence], sources: [originalSource], fidelity: [verified], semanticAssessment: { status: "supported", evidenceIds: [fabricatedEvidence.evidenceId] } }).reason, "ORIGINAL_SOURCE_EVIDENCE_BINDING_INVALID", "verified passage authority cannot transfer to a fabricated passage from the same source");
assert.equal(assessOriginalSourceClaimAuthority({ claim: { ...factualClaim, supportingEvidenceIds: [secondEvidence.evidenceId] }, evidence: [secondEvidence], sources: [originalSource], fidelity: [verified], semanticAssessment: { status: "supported", evidenceIds: [secondEvidence.evidenceId] } }).reason, "ORIGINAL_SOURCE_EVIDENCE_BINDING_INVALID", "a claim cannot borrow another verified passage from the same source");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [originalSource], fidelity: [{ ...verified, passage: "Substituted passage" }], semanticAssessment: supportedAssessment }).reason, "ORIGINAL_SOURCE_EVIDENCE_BINDING_INVALID", "a substituted verified excerpt fails closed");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [originalSource], fidelity: [{ ...verified, sourceId: "academic:other" }], semanticAssessment: supportedAssessment }).reason, "ORIGINAL_SOURCE_EVIDENCE_BINDING_INVALID");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [originalSource], fidelity: [{ ...verified, sourceDocumentFingerprint: "0".repeat(64) }], semanticAssessment: supportedAssessment }).reason, "ORIGINAL_SOURCE_EVIDENCE_BINDING_INVALID");
assert.equal(assessOriginalSourceClaimAuthority({ claim: factualClaim, evidence, sources: [originalSource], fidelity: [verified, { ...verified }], semanticAssessment: supportedAssessment }).reason, "EVIDENCE_ID_DUPLICATE");
const multiPassageClaim = { ...factualClaim, supportingEvidenceIds: ["evidence-original", "evidence-second"] };
assert.equal(assessOriginalSourceClaimAuthority({ claim: multiPassageClaim, evidence: [...evidence, secondEvidence], sources: [originalSource], fidelity: [verified, secondVerified], semanticAssessment: { status: "supported", evidenceIds: ["evidence-original", "evidence-second"] } }).status, "accepted", "multiple independently verified passages from one source remain valid");
const secondReviewRequired = verifyOriginalSourceEvidence({ source, evidence: secondEvidence, document: { ...document, acquisition: "human_review_required" } });
assert.equal(assessOriginalSourceClaimAuthority({ claim: multiPassageClaim, evidence: [...evidence, secondEvidence], sources: [originalSource], fidelity: [verified, secondReviewRequired], semanticAssessment: { status: "supported", evidenceIds: ["evidence-original", "evidence-second"] } }).status, "requires_review", "mixed passage fidelity cannot be accepted");

let time = 0;
const observer = createCreatorScriptRefinementAcceptanceObserver({ now: () => time, routeBudgetMs: 300_000 });
for (const [stage, elapsed] of [["research_acquisition", 25_000], ["source_passage_verification", 15_000], ["script_rewriting", 80_000], ["claim_evidence_assessment", 35_000], ["editorial_goal_assessment", 25_000], ["proposal_validation", 5_000], ["persistence", 2_000]]) {
  await observer.run(stage, async () => { time += elapsed; });
}
const offlineReport = observer.report({ evidenceFidelity: true, claimAuthority: true, lifecycle: true, casPersistence: true, scriptSceneIntegrity: true, liveProviderVerified: false });
assert.equal(offlineReport.status, "REVIEW_REQUIRED");
assert.equal(offlineReport.operationalReliability, true);
assert.deepEqual(offlineReport.operationalTiming, { kind: "synthetic_simulation", runtimeCancellationEnforced: false, comparisonOnly: true });
assert.equal(offlineReport.totalElapsedMs, 187_000, "187-second result is a synthetic timing simulation");
assert.deepEqual(offlineReport.remainingBlockers, ["LIVE_PROVIDER_RUNTIME_NOT_VERIFIED"]);
let slowTime = 0;
const slowObserver = createCreatorScriptRefinementAcceptanceObserver({ now: () => slowTime, routeBudgetMs: 300_000 });
await slowObserver.run("research_acquisition", async () => { slowTime += 301_000; });
const syntheticSlowReport = slowObserver.report({ evidenceFidelity: true, claimAuthority: true, lifecycle: true, casPersistence: true, scriptSceneIntegrity: true, liveProviderVerified: false });
assert.equal(syntheticSlowReport.status, "BLOCKED");
assert.equal(syntheticSlowReport.operationalTiming.runtimeCancellationEnforced, false, "301-second simulation classifies after completion; it does not claim active cancellation");
assert.ok(syntheticSlowReport.remainingBlockers.includes("SYNTHETIC_ROUTE_BUDGET_EXCEEDED"));
await assert.rejects(() => observer.run("script_rewriting", async () => { time += 1_000; throw new Error("PROVIDER_TIMEOUT"); }), /PROVIDER_TIMEOUT/);
await assert.rejects(() => observer.run("claim_evidence_assessment", async () => { time += 500; throw new Error("REQUEST_ABORT_INTERRUPTED"); }), /REQUEST_ABORT_INTERRUPTED/);
await assert.rejects(() => observer.run("editorial_goal_assessment", async () => { time += 500; throw new Error("PROVIDER_OUTPUT_MALFORMED"); }), /PROVIDER_OUTPUT_MALFORMED/);

const context = { version: "0.10H-2H", sourceVersion: "0.10H-2E", editorialConstitution: "Preserve authority.", readiness: { status: "ready", editorialReadinessScore: 100, reviewReasons: [], primarySourceRequiredClaimIds: [], primarySourceCoveredClaimIds: [] }, claims: [{ claimId: "claim-1", claimType: "FACT", text: "A canonical fact.", supportingEvidenceIds: ["evidence-1"], counterEvidenceIds: [], contextualEvidenceIds: [] }], evidence: [{ evidenceId: "evidence-1", sourceId: "source-1", excerpt: "A canonical fact is documented here.", contextNote: null, locator: { section: "record", page: null, timecodeStartSec: null, timecodeEndSec: null } }], sources: [{ sourceId: "source-1", title: "Canonical source", url: "https://source.test/1", publisher: "Publisher", author: null, publishedAt: null, directness: "secondary", reviewStatus: "usable", searchLane: "supporting_evidence", sourceKind: "article" }] };
const script = createCreatorScript({ title: "Synthetic five-section project", sections: [{ id: "opening", kind: "opening", heading: "Opening", text: words("open", 120), claimIds: ["claim-1"], evidenceReviewRequired: false }, ...[1, 2, 3].map((number) => ({ id: `body-${number}`, kind: "body", heading: `Body ${number}`, text: words(`body${number}-`, 320), claimIds: ["claim-1"], evidenceReviewRequired: false })), { id: "conclusion", kind: "conclusion", heading: "Conclusion", text: words("end", 120), claimIds: [], evidenceReviewRequired: false }], targetDurationSec: 525, strategyFingerprint: "stage-4a-fingerprint", grounding: { context }, generatedAt: "2026-10-19T00:00:00.000Z", updatedAt: "2026-10-19T00:00:00.000Z" });
for (const [targetDurationSec, bodyWords] of [[180, 310], [525, 960], [900, 1_800]]) {
  const configured = createCreatorScript({ ...script, targetDurationSec, sections: [{ ...script.sections[0], text: words(`duration-${targetDurationSec}-open-`, targetDurationSec === 180 ? 50 : 120) }, { ...script.sections[1], text: words(`duration-${targetDurationSec}-body-`, bodyWords) }, { ...script.sections.at(-1), text: words(`duration-${targetDurationSec}-end-`, targetDurationSec === 180 ? 50 : 120) }] });
  assert.equal(getCreatorScriptDurationContractForScript(configured, "en").status, "compliant", `${targetDurationSec}s persisted configuration remains valid`);
}
const scenes = Array.from({ length: 36 }, (_, index) => ({ id: `scene-${index + 1}`, scriptRevision: script.revision, narration: `Scene ${index + 1}` }));
const state = buildCreatorProjectState({ brief: { topic: "Synthetic", language: "en", country: "US", ageGroup: "adult", contentType: "documentary", format: "youtube_video", durationPreset: "custom", durationSec: 525, customDurationSec: 525, qualityMode: "quality", targetPlatforms: ["youtube"] }, strategy: { mentorResult: null, selectedDirectionId: "direction", selectedHook: "hook", strategyFingerprint: script.strategyFingerprint, script, pendingRefinement: null, revisionHistory: [] }, production: { package: { version: "fixture" }, refinedScenes: scenes, backgroundMusic: null, projectContinuityMode: "continuous", sceneContinuityModes: {}, voicePreferences: null }, createReview: { scenes }, publish: { metadata: null, thumbnail: null, thumbnailDesign: null, confirmations: {}, packageDownloaded: false, packageSignature: "", finalVideoUrl: "https://assets.test/previous.mp4", finalVideoSignature: "previous-signature" } });
let project = { id: "stage-4a-project", owner_user_id: "owner-4a", flow_type: "creator_lab", title: "Synthetic", scenes: structuredClone(scenes), refined_creator_scenes: structuredClone(scenes), updated_at: "revision-1", exported_movie_url: "https://assets.test/previous.mp4", export_signature: "previous-signature", exported_movie_result: attachCreatorProjectState({}, state) };
let revision = 1; let snapshotCount = 0; let conflictNext = false;
const repository = { getForOwner: async () => structuredClone(project), saveForOwner: async (patch) => {
  if (conflictNext) { conflictNext = false; throw new Error("PROJECT_SAVE_CONFLICT"); }
  assert.equal(patch.expectedUpdatedAt, project.updated_at);
  revision += 1;
  project = { ...project, ...(Object.hasOwn(patch, "scenes") ? { scenes: patch.scenes } : {}), ...(Object.hasOwn(patch, "refinedCreatorScenes") ? { refined_creator_scenes: patch.refinedCreatorScenes } : {}), ...(Object.hasOwn(patch, "exportedMovieUrl") ? { exported_movie_url: patch.exportedMovieUrl } : {}), ...(Object.hasOwn(patch, "exportSignature") ? { export_signature: patch.exportSignature } : {}), exported_movie_result: patch.exportedMovieResult, updated_at: `revision-${revision}` };
  return { project: structuredClone(project), created: false };
} };
const candidateSections = script.sections.map((section) => ({ ...section, text: `${section.text} refined`, lineage: { sourceSectionIds: [section.id] } }));
const providers = { research: async () => ({ sources: [], verifiedEvidence: [] }), rewrite: async () => ({ sections: candidateSections, addedClaims: [], addedEvidence: [], goalResults: [] }), verifyClaims: async () => [], assess: async ({ goals }) => goals.map((goal) => ({ goalId: goal.goalId, status: "satisfied", sectionIds: ["body-1"], summary: "The requested progression changed materially." })) };
const jiti = createJiti(import.meta.url, { interopDefault: true, alias: { "@": new URL("..", import.meta.url).pathname.replace(/\/$/, ""), "server-only": new URL("../lib/creator/projectState.ts", import.meta.url).pathname } });
const { POST } = await jiti.import("../app/api/creator-script/refine/route.ts");
const handle = POST.handleForTest;
const dependencies = { authenticate: async () => ({ id: "owner-4a", email: "owner@test.invalid", providerUser: { id: "owner-4a" } }), persistence: () => ({ projectRepository: repository }), editorialProviders: () => providers, captureProductionSnapshot: async () => { snapshotCount += 1; } };
const priorGate = process.env.CREATOR_SCRIPT_FULL_REFINEMENT_OFFLINE_ENABLED; const priorEnv = process.env.NODE_ENV; const priorKey = process.env.OPENAI_API_KEY;
process.env.CREATOR_SCRIPT_FULL_REFINEMENT_OFFLINE_ENABLED = "true"; process.env.NODE_ENV = "test"; process.env.OPENAI_API_KEY = "offline-not-used";
const request = (body) => new Request("http://localhost/api/creator-script/refine", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const generate = async () => { const response = await handle(request({ projectId: project.id, action: "generate", scope: "whole_script", mode: "editorial_rewrite", revision: readCreatorProjectState(project).strategy.script.revision, instruction: "Improve progression without changing factual authority." }), dependencies); return { response, payload: await response.json() }; };
let generated = await generate();
assert.equal(generated.response.status, 200);
assert.equal(readCreatorProjectState(project).strategy.script.revision, 1);
assert.equal(project.scenes.length, 36);
const firstProposalId = generated.payload.pendingRefinement.proposalId;
let discardedResponse = await handle(request({ projectId: project.id, action: "discard", revision: 1, proposalId: firstProposalId }), dependencies);
assert.equal(discardedResponse.status, 200);
assert.equal(readCreatorProjectState(project).strategy.script.revision, 1);
assert.equal(project.scenes.length, 36);
generated = await generate();
const proposalId = generated.payload.pendingRefinement.proposalId;
const staleResponse = await handle(request({ projectId: project.id, action: "apply", revision: 1, proposalId: "stale-proposal" }), dependencies);
assert.equal(staleResponse.status, 409);
assert.equal(project.scenes.length, 36);
conflictNext = true;
const conflictResponse = await handle(request({ projectId: project.id, action: "apply", revision: 1, proposalId }), dependencies);
assert.equal(conflictResponse.status, 409);
assert.equal(readCreatorProjectState(project).strategy.script.revision, 1);
assert.equal(project.scenes.length, 36);
const applyResponse = await handle(request({ projectId: project.id, action: "apply", revision: 1, proposalId }), dependencies);
assert.equal(applyResponse.status, 200);
assert.equal(readCreatorProjectState(project).strategy.script.revision, 2);
assert.equal(project.scenes.length, 0);
assert.equal(snapshotCount, 2, "snapshot attempted before conflicting and successful intentional apply only");
assert.equal(readCreatorProjectState(project).strategy.revisionHistory.length, 1);
if (priorGate === undefined) delete process.env.CREATOR_SCRIPT_FULL_REFINEMENT_OFFLINE_ENABLED; else process.env.CREATOR_SCRIPT_FULL_REFINEMENT_OFFLINE_ENABLED = priorGate;
if (priorEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = priorEnv;
if (priorKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = priorKey;

const acceptanceReport = { ...offlineReport, evidenceFidelity: verified.state === "source_verified", refinementLifecycle: true, casPersistence: true, scriptSceneIntegrity: true, recommendedStage4B: ["one authorized research-backed rewrite with independently retrieved original-source documents", "measure real provider stage latency without automatic retry", "exercise explicit Apply and Discard on a synthetic acceptance project only"] };
assert.equal(acceptanceReport.status, "REVIEW_REQUIRED");
console.log(JSON.stringify({ stage: "STAGE_4A_CREATOR_REFINEMENT_ACCEPTANCE", report: acceptanceReport }, null, 2));
console.log("STAGE_4A_CREATOR_REFINEMENT_ACCEPTANCE=PASS");
