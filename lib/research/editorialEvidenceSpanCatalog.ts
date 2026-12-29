import { createHash } from "node:crypto";
import {
  classifyEditorialGroundingSpanSpecificity,
  createEditorialGroundingPassages,
  type EditorialGroundingCandidateSpan,
} from "./editorialGroundingRepair.ts";
import { canonicalResearchUrl } from "./orchestratedResearch.ts";
import { MAX_REQUIRED_ORIGINAL_SOURCE_BLOCKS } from "./creatorResearchIntent.ts";
import type { ResearchSource } from "./sourceContract.ts";
import { pmcArchiveIdentity, pmcArchiveSourceId, readPmcArchivePassage, rehydratePmcArchiveText,
  htmlCaptureSourceId, rehydrateHtmlSourceCapture, HTML_CAPTURE_V2_FORMAT, type HtmlCaptureReceipt,
  type PmcTextReceipt } from "./originalSourceRepresentation.ts";
import { readOriginalSourceHtmlBlocks } from "./originalSourceEvidence.ts";

export const EDITORIAL_EVIDENCE_SPAN_CATALOG_VERSION = "0.19B" as const;
export const EDITORIAL_EVIDENCE_SPAN_IDENTITY_VERSION =
  "editorial-evidence-span-v2" as const;
export const EDITORIAL_EVIDENCE_SEGMENTATION_VERSION =
  "editorial-grounding-segmentation-v1" as const;

export type EditorialEvidenceSpanRange = {
  start: number;
  end: number;
  unit: "utf16_code_unit";
};

export type EditorialEvidenceSpanV2 = EditorialGroundingCandidateSpan & {
  identityVersion: typeof EDITORIAL_EVIDENCE_SPAN_IDENTITY_VERSION;
  segmentationVersion: typeof EDITORIAL_EVIDENCE_SEGMENTATION_VERSION;
  canonicalSourceIdentity: string;
  sourceContentDigest: string;
  passageDigest: string;
  range: EditorialEvidenceSpanRange;
};

export type EditorialEvidenceSpanCatalog = {
  version: typeof EDITORIAL_EVIDENCE_SPAN_CATALOG_VERSION;
  segmentationVersion: typeof EDITORIAL_EVIDENCE_SEGMENTATION_VERSION;
  spans: EditorialEvidenceSpanV2[];
};

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value: Record<string, unknown>) {
  return JSON.stringify(value);
}

function clean(value: string | null) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Canonical source identity precedence:
 * 1. repository-authoritative canonical URL;
 * 2. adapter plus provider external ID;
 * 3. canonical sourceId fallback.
 */
export function createCanonicalEditorialSourceIdentity(source: ResearchSource) {
  const canonicalUrl = canonicalResearchUrl(source.url);
  if (canonicalUrl) {
    return `url:${canonicalUrl}`;
  }
  const externalId = clean(source.externalId);
  if (externalId) {
    return `adapter-external:${canonicalJson({
      adapterId: source.adapterId,
      externalId,
    })}`;
  }
  const sourceId = source.sourceId.trim();
  if (!sourceId) {
    throw new Error("EDITORIAL_EVIDENCE_CATALOG_SOURCE_ID_REQUIRED");
  }
  return `source-id:${sourceId}`;
}

function createSourceContentDigest(source: ResearchSource) {
  return digest(canonicalJson({
    version: "editorial-evidence-source-content-v1",
    evidenceBearingText: source.summary || "",
  }));
}

function createSourceAuthoritySemantics(
  source: ResearchSource,
  canonicalSourceIdentity: string,
) {
  return canonicalJson({
    canonicalSourceIdentity,
    sourceId: source.sourceId,
    adapterId: source.adapterId,
    mediaKind: source.mediaKind,
    externalId: clean(source.externalId) || null,
  });
}

function createPassageDigest(text: string) {
  return digest(text.replace(/\s+/gu, " ").trim());
}

function createSpanIdentity(input: {
  canonicalSourceIdentity: string;
  sourceContentDigest: string;
  passageDigest: string;
  range: EditorialEvidenceSpanRange;
}) {
  return canonicalJson({
    identityVersion: EDITORIAL_EVIDENCE_SPAN_IDENTITY_VERSION,
    segmentationVersion: EDITORIAL_EVIDENCE_SEGMENTATION_VERSION,
    canonicalSourceIdentity: input.canonicalSourceIdentity,
    sourceContentDigest: input.sourceContentDigest,
    range: input.range,
    passageDigest: input.passageDigest,
  });
}

/**
 * Builds a serializable, order-independent catalog for a frozen research
 * snapshot. Source metrics and presentation metadata never affect identity.
 */
export type RequiredOriginalSourceReceipt = {
  sourceId: string;
  url: string;
  documentSha256: string;
  representation?: PmcTextReceipt;
  htmlCapture?: HtmlCaptureReceipt;
  blocks: Array<{ start: number; end: number; rawStart: number; rawEnd: number; sha256: string }>;
};

export function normalizeRequiredOriginalSourceReceipts(
  value: unknown,
  sources: readonly ResearchSource[],
): RequiredOriginalSourceReceipt[] {
  if (value === undefined) return [];
  const invalid = () => new Error("REQUIRED_ORIGINAL_SOURCE_RECEIPT_INVALID");
  const validHash = (hash: unknown): hash is string => typeof hash === "string" && /^[a-f\d]{64}$/u.test(hash);
  const boundedOffset = (offset: unknown): offset is number => typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0 && offset <= 1024 * 1024;
  if (!Array.isArray(value) || !value.length || value.length > 4) throw invalid();
  const sourceById = new Map(sources.map(source => [source.sourceId, source]));
  const urls = new Set<string>();
  let blockCount = 0;
  return value.map((receipt: Partial<RequiredOriginalSourceReceipt> | null) => {
    if (!receipt || typeof receipt.sourceId !== "string" || typeof receipt.url !== "string" ||
        !validHash(receipt.documentSha256) || !Array.isArray(receipt.blocks) ||
        !receipt.blocks.length || receipt.blocks.length > 8) throw invalid();
    const { sourceId, url, documentSha256, representation, htmlCapture } = receipt;
    if (Boolean(pmcArchiveIdentity(url)) !== (representation !== undefined)) throw invalid();
    if (representation !== undefined && htmlCapture !== undefined) throw invalid();
    let archive;
    let htmlBlocks: ReturnType<typeof readOriginalSourceHtmlBlocks> | undefined;
    try {
      if (htmlCapture !== undefined) {
        const document = rehydrateHtmlSourceCapture(url, documentSha256, htmlCapture);
        htmlBlocks = readOriginalSourceHtmlBlocks(document);
      }
      archive = representation === undefined ? undefined : rehydratePmcArchiveText(url, documentSha256, representation);
    } catch {
      throw invalid();
    }
    const source = sourceById.get(sourceId);
    const summary = source?.summary;
    const expectedSourceId = htmlCapture ? htmlCaptureSourceId(url, htmlCapture.captureSha256, htmlCapture.format)
      : archive ? pmcArchiveSourceId(url, documentSha256) : `web:${url}`;
    if (!summary || canonicalResearchUrl(source.url) !== canonicalResearchUrl(url) ||
        sourceId !== expectedSourceId || urls.has(url)) throw invalid();
    urls.add(url);
    blockCount += receipt.blocks.length;
    if (blockCount > MAX_REQUIRED_ORIGINAL_SOURCE_BLOCKS) throw invalid();
    let end = 0;
    let rawEnd = 0;
    const blockHashes = new Set<string>();
    const blocks = receipt.blocks.map(block => {
      if (!block || !boundedOffset(block.start) || !boundedOffset(block.end) || !boundedOffset(block.rawStart) ||
          !boundedOffset(block.rawEnd) || block.rawStart < rawEnd || block.rawEnd <= block.rawStart ||
          block.start !== (end ? end + 1 : 0) || block.end > summary.length ||
          block.end - block.start < 24 || block.end - block.start > 2_000 ||
          (end > 0 && summary[end] !== " ") ||
          !validHash(block.sha256) || blockHashes.has(block.sha256) || digest(summary.slice(block.start, block.end)) !== block.sha256) throw invalid();
      if (archive) {
        try {
          if (readPmcArchivePassage(archive, block.rawStart, block.rawEnd) !== summary.slice(block.start, block.end)) throw invalid();
        } catch {
          throw invalid();
        }
      }
      if (htmlBlocks && !htmlBlocks.some(({ text, locator }) => locator.start === block.rawStart &&
          locator.end === block.rawEnd && text === summary.slice(block.start, block.end))) throw invalid();
      blockHashes.add(block.sha256);
      end = block.end;
      rawEnd = block.rawEnd;
      return { start: block.start, end, rawStart: block.rawStart, rawEnd, sha256: block.sha256 };
    });
    if (end !== summary.length) throw invalid();
    return { sourceId, url, documentSha256, blocks, ...(representation ? { representation: { format: representation.format,
      encoding: representation.encoding, decodedSha256: representation.decodedSha256, doi: representation.doi,
      downloadedBase64: representation.downloadedBase64 } } : {}),
      ...(htmlCapture ? { htmlCapture: htmlCapture.format === HTML_CAPTURE_V2_FORMAT ? {
        format: htmlCapture.format, url: htmlCapture.url, acquiredAt: htmlCapture.acquiredAt,
        contentType: htmlCapture.contentType, documentSha256, byteLength: htmlCapture.byteLength,
        encoding: htmlCapture.encoding, compressedSha256: htmlCapture.compressedSha256, compressedBase64: htmlCapture.compressedBase64,
        captureSha256: htmlCapture.captureSha256 } : { format: htmlCapture.format, url: htmlCapture.url, acquiredAt: htmlCapture.acquiredAt,
        contentType: htmlCapture.contentType, documentSha256, downloadedBase64: htmlCapture.downloadedBase64,
        captureSha256: htmlCapture.captureSha256 } } : {}) };
  }).toSorted((a, b) => a.sourceId.localeCompare(b.sourceId));
}

export function createEditorialEvidenceSpanCatalog(
  sources: readonly ResearchSource[],
  requiredSources: readonly RequiredOriginalSourceReceipt[] = [],
): EditorialEvidenceSpanCatalog {
  const requiredBySourceId = new Map(requiredSources.map(item => [item.sourceId, item]));
  const sourceIdentityBySourceId = new Map<string, string>();
  const sourceAuthorityByCanonicalIdentity = new Map<string, {
    contentDigest: string;
    authoritySemantics: string;
  }>();
  const spanSemanticsById = new Map<string, string>();
  const spans: EditorialEvidenceSpanV2[] = [];

  for (const source of sources) {
    if (!source.sourceId.trim()) {
      throw new Error("EDITORIAL_EVIDENCE_CATALOG_SOURCE_ID_REQUIRED");
    }
    const canonicalSourceIdentity =
      createCanonicalEditorialSourceIdentity(source);
    const required = requiredBySourceId.get(source.sourceId);
    const archive = required?.representation;
    const htmlCapture = required?.htmlCapture;
    const sourceContentDigest = htmlCapture ? digest(canonicalJson({ version: htmlCapture.format,
      documentSha256: required.documentSha256, captureSha256: htmlCapture.captureSha256, content: source.summary })) :
      archive ? digest(canonicalJson({ version: archive.format,
      documentSha256: required.documentSha256, decodedSha256: archive.decodedSha256, content: source.summary })) :
      createSourceContentDigest(source);
    const authoritySemantics = createSourceAuthoritySemantics(
      source,
      canonicalSourceIdentity,
    );

    const existingIdentity = sourceIdentityBySourceId.get(source.sourceId);
    if (existingIdentity !== undefined) {
      throw new Error(
        existingIdentity === canonicalSourceIdentity
          ? `EDITORIAL_EVIDENCE_CATALOG_SOURCE_DUPLICATE:${source.sourceId}`
          : `EDITORIAL_EVIDENCE_CATALOG_SOURCE_ID_COLLISION:${source.sourceId}`,
      );
    }
    sourceIdentityBySourceId.set(source.sourceId, canonicalSourceIdentity);

    const existingAuthority = sourceAuthorityByCanonicalIdentity.get(
      canonicalSourceIdentity,
    );
    if (existingAuthority) {
      if (existingAuthority.contentDigest !== sourceContentDigest) {
        throw new Error(
          "EDITORIAL_EVIDENCE_CATALOG_SOURCE_CONTENT_CONFLICT",
        );
      }
      if (existingAuthority.authoritySemantics !== authoritySemantics) {
        throw new Error(
          "EDITORIAL_EVIDENCE_CATALOG_SOURCE_IDENTITY_COLLISION",
        );
      }
      throw new Error("EDITORIAL_EVIDENCE_CATALOG_SOURCE_DUPLICATE");
    }
    sourceAuthorityByCanonicalIdentity.set(canonicalSourceIdentity, {
      contentDigest: sourceContentDigest,
      authoritySemantics,
    });

    const content = source.summary || "";
    const passages = required ? required.blocks.map(({ start, end }) => {
      const text = content.slice(start, end);
      return { start, end, text, evidenceSpecificity: classifyEditorialGroundingSpanSpecificity(text) };
    }) : createEditorialGroundingPassages(content);
    for (const passage of passages) {
      const range: EditorialEvidenceSpanRange = {
        start: passage.start,
        end: passage.end,
        unit: "utf16_code_unit",
      };
      const passageDigest = createPassageDigest(passage.text);
      const identity = createSpanIdentity({
        canonicalSourceIdentity,
        sourceContentDigest,
        passageDigest,
        range,
      });
      const spanId = `span:v2:${digest(identity)}`;
      const spanSemantics = canonicalJson({
        identity,
        sourceId: source.sourceId,
        text: passage.text,
        evidenceSpecificity: passage.evidenceSpecificity,
      });
      const existingSpanSemantics = spanSemanticsById.get(spanId);
      if (
        existingSpanSemantics !== undefined &&
        existingSpanSemantics !== spanSemantics
      ) {
        throw new Error(
          `EDITORIAL_EVIDENCE_CATALOG_SPAN_IDENTITY_COLLISION:${spanId}`,
        );
      }
      if (existingSpanSemantics !== undefined) {
        throw new Error(`EDITORIAL_EVIDENCE_CATALOG_SPAN_DUPLICATE:${spanId}`);
      }
      spanSemanticsById.set(spanId, spanSemantics);
      spans.push({
        spanId,
        sourceId: source.sourceId,
        text: passage.text,
        evidenceSpecificity: passage.evidenceSpecificity,
        identityVersion: EDITORIAL_EVIDENCE_SPAN_IDENTITY_VERSION,
        segmentationVersion: EDITORIAL_EVIDENCE_SEGMENTATION_VERSION,
        canonicalSourceIdentity,
        sourceContentDigest,
        passageDigest,
        range,
      });
    }
  }

  return {
    version: EDITORIAL_EVIDENCE_SPAN_CATALOG_VERSION,
    segmentationVersion: EDITORIAL_EVIDENCE_SEGMENTATION_VERSION,
    spans: spans.toSorted((left, right) => left.spanId.localeCompare(right.spanId)),
  };
}

export function getEditorialEvidenceSpanById(
  catalog: EditorialEvidenceSpanCatalog,
  spanId: string,
) {
  return catalog.spans.find((span) => span.spanId === spanId) || null;
}

export function assertEditorialEvidenceSpanOwnership(input: {
  catalog: EditorialEvidenceSpanCatalog;
  spanId: string;
  sourceId: string;
}) {
  const span = getEditorialEvidenceSpanById(input.catalog, input.spanId);
  if (!span) {
    throw new Error(`EDITORIAL_EVIDENCE_CATALOG_SPAN_NOT_FOUND:${input.spanId}`);
  }
  if (span.sourceId !== input.sourceId) {
    throw new Error(
      `EDITORIAL_EVIDENCE_CATALOG_SPAN_SOURCE_MISMATCH:${input.spanId}`,
    );
  }
  return span;
}
