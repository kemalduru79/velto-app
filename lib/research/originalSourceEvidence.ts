import { createHash } from "node:crypto";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { canonicalResearchUrl } from "./orchestratedResearch.ts";
import type { ResearchSource } from "./sourceContract.ts";
import type { ResearchClaim, ResearchEvidence } from "./claimEvidenceGraph.ts";

export const ORIGINAL_SOURCE_EVIDENCE_STATES = [
  "provider_extracted",
  "source_verified",
  "requires_review",
  "rejected",
] as const;

export type OriginalSourceEvidenceState = typeof ORIGINAL_SOURCE_EVIDENCE_STATES[number];

export type OriginalSourceDocument = {
  sourceId: string;
  url: string;
  content: string;
  acquisition: "trusted_fixture" | "trusted_fetch" | "human_review_required";
  authority: "original_research" | "primary_document" | "secondary_reporting" | "unknown";
  expectedSha256?: string;
  contentType?: string;
};

export type OriginalSourceTextRange = { start: number; end: number; unit: "utf16_code_unit" };

type HtmlSourceProjection = {
  version: "original-html-block-v1";
  blockTextSha256: string;
  textRange: OriginalSourceTextRange;
};

export type OriginalSourceEvidenceResult = {
  state: OriginalSourceEvidenceState;
  evidenceId: string;
  sourceId: string;
  sourceUrl: string;
  passage: string;
  passageDigest: string;
  sourceDocumentFingerprint: string | null;
  locator: OriginalSourceTextRange | null;
  htmlProjection?: HtmlSourceProjection;
  evidenceLocator: ResearchEvidence["locator"];
  documentAuthority: OriginalSourceDocument["authority"] | null;
  verificationBindingDigest: string;
  reason: string;
};

export type OriginalSourceClaimAuthorityResult = {
  claimId: string;
  status: "accepted" | "requires_review" | "rejected";
  reason: string;
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const compact = (value: string) => value.replace(/\s+/gu, " ").trim();
const locatorIdentity = (locator: ResearchEvidence["locator"]) => JSON.stringify([
  locator.section,
  locator.page,
  locator.timecodeStartSec,
  locator.timecodeEndSec,
]);
const verificationBindingDigest = (result: Omit<OriginalSourceEvidenceResult, "verificationBindingDigest">) => digest(JSON.stringify([
  result.state,
  result.evidenceId,
  result.sourceId,
  result.sourceUrl,
  result.passage,
  result.passageDigest,
  result.sourceDocumentFingerprint,
  result.locator,
  result.evidenceLocator,
  result.documentAuthority,
  result.reason,
  ...(result.htmlProjection ? [result.htmlProjection] : []),
]));

const range = (start: number, end: number): OriginalSourceTextRange => ({
  start,
  end,
  unit: "utf16_code_unit",
});

type HtmlChild = DefaultTreeAdapterTypes.ChildNode;
type HtmlElement = DefaultTreeAdapterTypes.Element;
type HtmlBlock = { locator: OriginalSourceTextRange; text: string };

const BLOCK_TAGS = new Set(["p", "div", "blockquote", "figcaption", "li", "td"]);
const INLINE_TAGS = new Set(["a", "abbr", "b", "br", "cite", "em", "i", "small", "span", "strong", "sub", "sup"]);
const INERT_TAGS = new Set(["head", "script", "style", "template", "noscript", "iframe", "textarea", "xmp"]);
const SCRIPT_DIGITS = {
  sub: "₀₁₂₃₄₅₆₇₈₉₋₊",
  sup: "⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺",
};

function isElement(node: HtmlChild): node is HtmlElement {
  return "tagName" in node && node.namespaceURI === "http://www.w3.org/1999/xhtml";
}

function isInert(element: HtmlElement) {
  return INERT_TAGS.has(element.tagName) || element.attrs.some(({ name, value }) =>
    name === "hidden" || name === "inert" || name === "style" || (name === "aria-hidden" && value.toLowerCase() === "true"));
}

function projectInlineText(element: HtmlElement, depth = 0): string | null {
  if (depth > 32) return null;
  const loc = element.sourceCodeLocation;
  if (!loc?.startTag) return null;
  if (element.tagName === "br") return " ";
  if (!loc.endTag) return null;
  let cursor = loc.startTag.endOffset;
  const parts: string[] = [];
  for (const child of element.childNodes) {
    const childLoc = child.sourceCodeLocation;
    if (!childLoc || childLoc.startOffset !== cursor || childLoc.endOffset > loc.endTag.startOffset) return null;
    cursor = childLoc.endOffset;
    if ("value" in child && child.nodeName === "#text") {
      parts.push(child.value);
    } else if (isElement(child) && INLINE_TAGS.has(child.tagName) && !isInert(child)) {
      const text = projectInlineText(child, depth + 1);
      if (text === null) return null;
      parts.push(text);
    } else {
      return null;
    }
  }
  if (cursor !== loc.endTag.startOffset) return null;
  const text = parts.join("");
  if (element.tagName !== "sub" && element.tagName !== "sup") return text;
  if (!/^[0-9+−-]+$/u.test(text)) return null;
  const digits = SCRIPT_DIGITS[element.tagName];
  return Array.from(text, character => digits[
    "0123456789-+".indexOf(character === "−" ? "-" : character)
  ]).join("");
}

function originalElementChildren(element: HtmlElement): HtmlElement[] | null {
  const loc = element.sourceCodeLocation;
  if (!loc?.startTag || !loc.endTag) return null;
  const elements: HtmlElement[] = [];
  let cursor = loc.startTag.endOffset;
  for (const child of element.childNodes) {
    const offset = child.sourceCodeLocation;
    if (!offset || offset.startOffset !== cursor || offset.endOffset > loc.endTag.startOffset) return null;
    cursor = offset.endOffset;
    if (child.nodeName === "#text" && "value" in child && !compact(child.value)) continue;
    if (!isElement(child)) return null;
    elements.push(child);
  }
  return cursor === loc.endTag.startOffset ? elements : null;
}

const TABLE_NOTE_MARKER = /\*+|†+|‡+|\[[0-9a-z]{1,3}\]/gu;

function adjacentTableNotes(table: HtmlElement) {
  const parent = table.parentNode;
  const anchor = parent && "tagName" in parent && parent.tagName === "figure" ? parent : table;
  const siblings = anchor.parentNode?.childNodes ?? [];
  const notes = new Map<string, { start: number; end: number; sha256: string }>();
  let cursor = anchor.sourceCodeLocation?.endOffset;
  for (const sibling of siblings.slice(siblings.indexOf(anchor) + 1)) {
    const loc = sibling.sourceCodeLocation;
    if (!loc || cursor !== loc.startOffset) break;
    cursor = loc.endOffset;
    if (sibling.nodeName === "#text" && "value" in sibling && !compact(sibling.value)) continue;
    if (!isElement(sibling) || sibling.tagName !== "p" || isInert(sibling)) break;
    const text = compact(projectInlineText(sibling) ?? "");
    const marker = text.match(/^(\*+|†+|‡+|\[[0-9a-z]{1,3}\])\s/u)?.[1];
    if (!marker) break;
    if (notes.has(marker) || notes.size === 4) return null;
    notes.set(marker, { start: loc.startOffset, end: loc.endOffset, sha256: digest(text) });
  }
  return notes;
}

/** Preserve cell coordinates in one complete original table block. */
function projectOriginalTable(table: HtmlElement): string | null {
  const sections = originalElementChildren(table);
  if (sections?.length !== 1 || sections[0].tagName !== "tbody" || isInert(sections[0])) return null;
  const rows = originalElementChildren(sections[0]);
  if (!rows || rows.length < 2 || rows.length > 20) return null;
  const columns: Array<[string, number]> = [];
  const values: string[][] = [];
  let width = 0;
  for (const [index, row] of rows.entries()) {
    if (row.tagName !== "tr" || isInert(row)) return null;
    const cells = originalElementChildren(row);
    if (!cells?.length || cells.length > 16) return null;
    const texts: string[] = [];
    for (const cell of cells) {
      if (cell.tagName !== "td" && cell.tagName !== "th") return null;
      if (cell.attrs.some(({ name, value }) =>
        name !== "colspan" && (name !== "style" || !/^vertical-align:\s*(?:top|middle|bottom);?$/iu.test(value)))) return null;
      const colspan = cell.attrs.find(({ name }) => name === "colspan")?.value;
      if (colspan !== undefined && (index !== 0 || !/^[1-4]$/u.test(colspan))) return null;
      const descendants = [...cell.childNodes];
      while (descendants.length) {
        const child = descendants.pop()!;
        if (!isElement(child)) continue;
        if (child.tagName === "sup" || child.attrs.some(attr => attr.name === "href" && attr.value.startsWith("#"))) return null;
        descendants.push(...child.childNodes);
      }
      const projected = projectInlineText(cell);
      if (projected === null) return null;
      const text = compact(projected);
      if (index === 0) {
        if (!text || (cell.tagName !== "th" && colspan === undefined)) return null;
        const span = Number(colspan ?? 1);
        columns.push([text, span]);
        width += span;
      } else texts.push(text);
    }
    if (index > 0) {
      if (texts.length !== width) return null;
      values.push(texts);
    }
  }
  const markers = new Map<string, Array<[number, number]>>();
  const headers = columns.flatMap(([label, span]) => Array<string>(span).fill(label));
  for (const [row, entries] of [headers, ...values].entries()) {
    for (const [column, text] of entries.entries()) {
      for (const marker of new Set(text.match(TABLE_NOTE_MARKER) ?? [])) {
        const cells = markers.get(marker) ?? [];
        cells.push([row - 1, column]);
        markers.set(marker, cells);
      }
    }
  }
  const adjacent = adjacentTableNotes(table);
  if (markers.size && (!adjacent || [...markers.keys()].some(marker => !adjacent.has(marker)))) return null;
  const notes = [...markers].map(([marker, cells]) => ({ marker, cells, ...adjacent!.get(marker)! }));
  const projected = JSON.stringify({ columns, rows: values, ...(notes.length ? { notes } : {}) });
  return projected.length <= 1_200 ? projected : null;
}

/**
 * Extract complete source-backed blocks, with offsets in the retained decoded HTML.
 * Parse HTML structure before projecting the inline text; the raw document is never rewritten.
 */
export function readOriginalSourceHtmlBlocks(document: OriginalSourceDocument): HtmlBlock[] {
  if (document.acquisition !== "trusted_fetch" || !document.expectedSha256 ||
      document.expectedSha256 !== digest(document.content) ||
      !/^text\/html(?:;|$)/iu.test(document.contentType || "")) return [];
  const tree = parse(document.content, { sourceCodeLocationInfo: true });
  const blocks: HtmlBlock[] = [];
  const pending: HtmlChild[] = [...tree.childNodes];
  while (pending.length) {
    const node = pending.pop()!;
    if (!isElement(node) || isInert(node)) continue;
    const loc = node.sourceCodeLocation;
    if (node.tagName === "table" && loc?.endTag) {
      const table = projectOriginalTable(node);
      if (table) {
        blocks.push({ locator: range(loc.startOffset, loc.endOffset), text: table });
        continue;
      }
    }
    for (const child of node.childNodes) pending.push(child);
    if (!loc?.endTag || !BLOCK_TAGS.has(node.tagName)) continue;
    const projected = projectInlineText(node);
    const text = projected === null ? "" : compact(projected);
    if (text) blocks.push({ locator: range(loc.startOffset, loc.endOffset), text });
  }
  return blocks.sort((left, right) => left.locator.start - right.locator.start);
}

export function verifyOriginalSourceEvidence(input: {
  source: ResearchSource;
  evidence: ResearchEvidence;
  document?: OriginalSourceDocument | null;
  htmlBlock?: OriginalSourceTextRange;
}): OriginalSourceEvidenceResult {
  const seal = (result: Omit<OriginalSourceEvidenceResult, "verificationBindingDigest">): OriginalSourceEvidenceResult => ({
    ...result,
    verificationBindingDigest: verificationBindingDigest(result),
  });
  const passage = compact(input.evidence.excerpt || "");
  const base = {
    evidenceId: input.evidence.evidenceId,
    sourceId: input.source.sourceId,
    sourceUrl: canonicalResearchUrl(input.source.url),
    passage,
    passageDigest: digest(passage),
    evidenceLocator: { ...input.evidence.locator },
  };
  if (input.evidence.sourceId !== input.source.sourceId) return seal({ ...base, state: "rejected", sourceDocumentFingerprint: null, locator: null, documentAuthority: null, reason: "EVIDENCE_SOURCE_IDENTITY_MISMATCH" });
  if (passage.length < 24) return seal({ ...base, state: "rejected", sourceDocumentFingerprint: null, locator: null, documentAuthority: null, reason: "PASSAGE_TOO_SHORT" });
  if (!input.document) return seal({ ...base, state: "provider_extracted", sourceDocumentFingerprint: null, locator: null, documentAuthority: null, reason: "ORIGINAL_SOURCE_DOCUMENT_UNAVAILABLE" });
  const documentFingerprint = digest(input.document.content);
  if (input.document.sourceId !== input.source.sourceId || canonicalResearchUrl(input.document.url) !== base.sourceUrl) return seal({ ...base, state: "rejected", sourceDocumentFingerprint: documentFingerprint, locator: null, documentAuthority: input.document.authority, reason: "SOURCE_IDENTITY_MISMATCH" });
  if (input.document.expectedSha256 && input.document.expectedSha256 !== documentFingerprint) return seal({ ...base, state: "rejected", sourceDocumentFingerprint: documentFingerprint, locator: null, documentAuthority: input.document.authority, reason: "SOURCE_DOCUMENT_FINGERPRINT_MISMATCH" });
  if (/^text\/html(?:;|$)/iu.test(input.document.contentType || "")) {
    if (input.document.acquisition === "human_review_required") {
      return seal({ ...base, state: "requires_review", sourceDocumentFingerprint: documentFingerprint, locator: null, documentAuthority: input.document.authority, reason: "DOCUMENT_ACQUISITION_REQUIRES_REVIEW" });
    }
    const matches = readOriginalSourceHtmlBlocks(input.document).flatMap(block => {
      if (input.htmlBlock && (input.htmlBlock.unit !== block.locator.unit ||
          input.htmlBlock.start !== block.locator.start || input.htmlBlock.end !== block.locator.end)) return [];
      const start = block.text.indexOf(passage);
      if (start < 0) return [];
      return [{ block, start, repeated: block.text.indexOf(passage, start + 1) >= 0 }];
    });
    const [match] = matches;
    if (!match) return seal({ ...base, state: "rejected", sourceDocumentFingerprint: documentFingerprint, locator: null, documentAuthority: input.document.authority, reason: "PASSAGE_NOT_FOUND_IN_SOURCE_HTML" });
    if (matches.length !== 1 || match.repeated) return seal({ ...base, state: "requires_review", sourceDocumentFingerprint: documentFingerprint, locator: null, documentAuthority: input.document.authority, reason: "PASSAGE_HTML_LOCATOR_AMBIGUOUS" });
    return seal({
      ...base,
      state: "source_verified",
      sourceDocumentFingerprint: documentFingerprint,
      locator: match.block.locator,
      htmlProjection: {
        version: "original-html-block-v1",
        blockTextSha256: digest(match.block.text),
        textRange: range(match.start, match.start + passage.length),
      },
      documentAuthority: input.document.authority,
      reason: "ORIGINAL_SOURCE_HTML_EXACT_MATCH",
    });
  }
  const exactStart = input.document.content.indexOf(passage);
  if (exactStart < 0) {
    const normalizedMatch = compact(input.document.content).includes(passage);
    return seal({ ...base, state: normalizedMatch ? "requires_review" : "rejected", sourceDocumentFingerprint: documentFingerprint, locator: null, documentAuthority: input.document.authority, reason: normalizedMatch ? "PASSAGE_REQUIRES_NORMALIZED_MATCH_REVIEW" : "PASSAGE_NOT_FOUND" });
  }
  const locator = { start: exactStart, end: exactStart + passage.length, unit: "utf16_code_unit" as const };
  if (input.document.acquisition === "human_review_required") return seal({ ...base, state: "requires_review", sourceDocumentFingerprint: documentFingerprint, locator, documentAuthority: input.document.authority, reason: "DOCUMENT_ACQUISITION_REQUIRES_REVIEW" });
  return seal({ ...base, state: "source_verified", sourceDocumentFingerprint: documentFingerprint, locator, documentAuthority: input.document.authority, reason: "ORIGINAL_SOURCE_EXACT_MATCH" });
}

export function assessOriginalSourceClaimAuthority(input: {
  claim: ResearchClaim & { supportingEvidenceIds: string[] };
  evidence: ResearchEvidence[];
  sources: ResearchSource[];
  fidelity: OriginalSourceEvidenceResult[];
  semanticAssessment: { status: "supported" | "unsupported" | "contradicted"; evidenceIds: string[] };
}): OriginalSourceClaimAuthorityResult {
  const evidenceIds = input.evidence.map((item) => item.evidenceId);
  const fidelityEvidenceIds = input.fidelity.map((item) => item.evidenceId);
  const semanticEvidenceIds = input.semanticAssessment.evidenceIds;
  if (new Set(evidenceIds).size !== evidenceIds.length || new Set(input.claim.supportingEvidenceIds).size !== input.claim.supportingEvidenceIds.length || new Set(fidelityEvidenceIds).size !== fidelityEvidenceIds.length || new Set(semanticEvidenceIds).size !== semanticEvidenceIds.length) return { claimId: input.claim.claimId, status: "rejected", reason: "EVIDENCE_ID_DUPLICATE" };
  if (!input.claim.supportingEvidenceIds.length || input.claim.supportingEvidenceIds.some((id) => !evidenceIds.includes(id))) return { claimId: input.claim.claimId, status: "rejected", reason: "SUPPORTING_EVIDENCE_MISSING" };
  if (input.semanticAssessment.status !== "supported" || !semanticEvidenceIds.length || semanticEvidenceIds.some((id) => !input.claim.supportingEvidenceIds.includes(id)) || input.claim.supportingEvidenceIds.some((id) => !semanticEvidenceIds.includes(id))) return { claimId: input.claim.claimId, status: "rejected", reason: input.semanticAssessment.status === "contradicted" ? "CLAIM_CONTRADICTED" : "CLAIM_NOT_SUBSTANTIVELY_SUPPORTED" };
  const supporting = input.evidence.filter((item) => input.claim.supportingEvidenceIds.includes(item.evidenceId));
  const sourceById = new Map(input.sources.map((source) => [source.sourceId, source]));
  const fidelityByEvidenceId = new Map(input.fidelity.map((item) => [item.evidenceId, item]));
  if (supporting.some((item) => !input.sources.some((source) => source.sourceId === item.sourceId))) return { claimId: input.claim.claimId, status: "rejected", reason: "SOURCE_PROVENANCE_MISSING" };
  const bindingMismatch = supporting.some((item) => {
    const source = sourceById.get(item.sourceId);
    const fidelity = fidelityByEvidenceId.get(item.evidenceId);
    const passage = compact(item.excerpt || "");
    return !source || !fidelity || fidelity.verificationBindingDigest !== verificationBindingDigest(fidelity) || fidelity.sourceId !== item.sourceId || fidelity.sourceUrl !== canonicalResearchUrl(source.url) || fidelity.passage !== passage || fidelity.passageDigest !== digest(passage) || locatorIdentity(fidelity.evidenceLocator) !== locatorIdentity(item.locator) || (fidelity.state === "source_verified" && (fidelity.sourceDocumentFingerprint === null || fidelity.locator === null));
  });
  if (bindingMismatch) return { claimId: input.claim.claimId, status: "rejected", reason: "ORIGINAL_SOURCE_EVIDENCE_BINDING_INVALID" };
  const fidelityStates = supporting.map((item) => fidelityByEvidenceId.get(item.evidenceId)!.state);
  if (fidelityStates.includes("rejected")) return { claimId: input.claim.claimId, status: "rejected", reason: "ORIGINAL_SOURCE_EVIDENCE_REJECTED" };
  if (fidelityStates.some((state) => state !== "source_verified")) return { claimId: input.claim.claimId, status: "requires_review", reason: "ORIGINAL_SOURCE_REVIEW_REQUIRED" };
  if (input.claim.propositionKind === "original_research_result") {
    const hasVerifiedOriginalResearch = supporting.some((item) => fidelityByEvidenceId.get(item.evidenceId)?.documentAuthority === "original_research");
    if (!hasVerifiedOriginalResearch) return { claimId: input.claim.claimId, status: "rejected", reason: "ORIGINAL_RESEARCH_PROVENANCE_REQUIRED" };
  }
  return { claimId: input.claim.claimId, status: "accepted", reason: "TRACEABLE_SOURCE_AND_SEMANTIC_SUPPORT" };
}
