import "server-only";

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { parse } from "parse5";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";
import { createPinnedDnsLookup } from "../security/pinnedDnsLookup.ts";
import { isUnsafeNetworkAddress } from "../security/safeRemoteMediaFetch.ts";
import { canonicalResearchUrl } from "./orchestratedResearch.ts";
import { readRequiredOriginalSourceBlockPlans, type CreatorResearchIntent } from "./creatorResearchIntent.ts";
import type { RequiredOriginalSourceReceipt } from "./editorialEvidenceSpanCatalog.ts";
import { readOriginalSourceHtmlBlocks, verifyOriginalSourceEvidence, type OriginalSourceDocument, type OriginalSourceTextRange } from "./originalSourceEvidence.ts";
import type { ResearchSource } from "./sourceContract.ts";
import { decodePmcArchiveText, pmcArchiveIdentity, pmcArchiveSourceId, PMC_TEXT_FORMAT, PMC_TEXT_LIMIT,
  readPmcArchivePassage, HTML_CAPTURE_ARTIFACT_LIMIT, HTML_CAPTURE_FORMAT, HTML_CAPTURE_LIMIT,
  rehydrateHtmlSourceCapture, serializeHtmlSourceCapture, matchesPinnedHtmlCaptureUrl, type HtmlCaptureReceipt,
  type HtmlSourceCapture, type HtmlSourceCaptureV2, type HtmlCaptureFormat, HTML_CAPTURE_V2_FORMAT, HTML_CAPTURE_V2_ARTIFACT_LIMIT, type PmcTextSelection } from "./originalSourceRepresentation.ts";

export type OriginalSourceAcquisitionProvenance = {
  sourceId: string;
  requestedUrl: string;
  finalUrl: string;
  redirectChain: string[];
  acquiredAt: string;
  contentType: string;
  byteLength: number;
  sha256: string;
  transport: "pinned_https";
};

export class OriginalSourceAcquisitionError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "OriginalSourceAcquisitionError";
  }
}

type ResolvedAddress = { address: string; family: 4 | 6 };
type ResponseBody = { status: number; headers: Record<string, string | undefined>; body: Buffer };

const normalizeHost = (value: string) => value.toLowerCase().replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
const parseUrl = (rawUrl: string) => {
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new OriginalSourceAcquisitionError("SOURCE_URL_INVALID", "Original-source URL is invalid."); }
  const hostname = normalizeHost(url.hostname);
  if (url.protocol !== "https:" || url.username || url.password || !hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) throw new OriginalSourceAcquisitionError("SOURCE_URL_UNSAFE", "Original-source URL is not an allowed public HTTPS URL.");
  return url;
};

async function defaultResolve(hostname: string): Promise<ResolvedAddress[]> {
  const literal = isIP(hostname);
  const records = literal ? [{ address: hostname, family: literal as 4 | 6 }] : await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => ({ address: record.address, family: record.family as 4 | 6 }));
}

async function defaultRequest(url: URL, selected: ResolvedAddress, timeoutMs: number, maxBytes: number, signal?: AbortSignal): Promise<ResponseBody> {
  if (signal?.aborted) throw new OriginalSourceAcquisitionError("SOURCE_FETCH_ABORTED", "Original-source acquisition was cancelled.");
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, { method: "GET", agent: false, servername: url.hostname, signal, lookup: createPinnedDnsLookup(selected), headers: { Accept: "text/plain,text/html,application/xhtml+xml", "User-Agent": "Velto-Original-Source-Acquisition/1.0" } }, (response) => {
      const declared = Number(response.headers["content-length"] || 0);
      if (Number.isFinite(declared) && declared > maxBytes) { response.destroy(); reject(new OriginalSourceAcquisitionError("SOURCE_DOCUMENT_TOO_LARGE", "Original-source document exceeds the configured size limit.")); return; }
      const chunks: Buffer[] = []; let total = 0;
      response.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) { response.destroy(); reject(new OriginalSourceAcquisitionError("SOURCE_DOCUMENT_TOO_LARGE", "Original-source document exceeds the configured size limit.")); return; }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({ status: response.statusCode || 0, headers: { location: response.headers.location, "content-type": response.headers["content-type"], "content-encoding": response.headers["content-encoding"] }, body: Buffer.concat(chunks, total) }));
      response.on("error", () => reject(new OriginalSourceAcquisitionError("SOURCE_FETCH_FAILED", "Original-source response was interrupted.")));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new OriginalSourceAcquisitionError("SOURCE_FETCH_TIMEOUT", "Original-source acquisition timed out.")));
    request.on("error", (error) => reject(signal?.aborted
      ? new OriginalSourceAcquisitionError("SOURCE_FETCH_ABORTED", "Original-source acquisition was cancelled.")
      : error instanceof OriginalSourceAcquisitionError ? error : new OriginalSourceAcquisitionError("SOURCE_FETCH_FAILED", "Original-source acquisition failed.")));
    request.end();
  });
}

const decodeDocument = (body: Buffer, contentType: string) => {
  if (!/^(?:text\/plain|text\/html|application\/xhtml\+xml)(?:;|$)/iu.test(contentType)) throw new OriginalSourceAcquisitionError("SOURCE_CONTENT_TYPE_UNSUPPORTED", "Original-source content type is unsupported.");
  const decoded = body.toString("utf8");
  if (!decoded.trim() || !Buffer.from(decoded, "utf8").equals(body)) throw new OriginalSourceAcquisitionError("SOURCE_DOCUMENT_DECODE_UNCERTAIN", "Original-source document could not be decoded exactly as UTF-8.");
  return decoded;
};

export async function acquireOriginalSourceDocument(input: {
  source: Pick<ResearchSource, "sourceId" | "url">;
  archive?: { documentSha256: string; selection: PmcTextSelection };
  authority: OriginalSourceDocument["authority"];
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  now?: () => string;
  resolve?: (hostname: string) => Promise<ResolvedAddress[]>;
  request?: (url: URL, selected: ResolvedAddress, timeoutMs: number, maxBytes: number, signal?: AbortSignal) => Promise<ResponseBody>;
}) {
  const maxBytes = Math.min(input.maxBytes ?? 2 * 1024 * 1024, input.archive ? PMC_TEXT_LIMIT : Infinity);
  const timeoutMs = input.timeoutMs ?? 15_000;
  const maxRedirects = input.maxRedirects ?? 3;
  const resolve = input.resolve ?? defaultResolve;
  const request = input.request ?? defaultRequest;
  const assertNotAborted = () => {
    if (input.signal?.aborted) throw new OriginalSourceAcquisitionError("SOURCE_FETCH_ABORTED", "Original-source acquisition was cancelled.");
  };
  assertNotAborted();
  let current = parseUrl(input.source.url);
  const requestedUrl = canonicalResearchUrl(current.toString());
  const redirectChain: string[] = [];
  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    assertNotAborted();
    const hostname = normalizeHost(current.hostname);
    const addresses = await resolve(hostname).catch(() => []);
    assertNotAborted(); // DNS may not support native abort; never connect after cancellation.
    if (!addresses.length) throw new OriginalSourceAcquisitionError("SOURCE_DNS_FAILED", "Original-source host could not be resolved.");
    if (addresses.some(({ address }) => isUnsafeNetworkAddress(address))) throw new OriginalSourceAcquisitionError("SOURCE_SSRF_REJECTED", "Original-source host resolved to a non-public address.");
    const selected = addresses.find(({ family }) => family === 4) ?? addresses[0];
    const response = await request(current, selected, timeoutMs, maxBytes, input.signal);
    assertNotAborted(); // Also covers injected transports that resolve after abort.
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.location;
      if (!location || redirectCount === maxRedirects) throw new OriginalSourceAcquisitionError("SOURCE_REDIRECT_REJECTED", "Original-source redirect is invalid or exceeded the limit.");
      current = parseUrl(new URL(location, current).toString());
      redirectChain.push(canonicalResearchUrl(current.toString()));
      continue;
    }
    if (response.status < 200 || response.status >= 300) throw new OriginalSourceAcquisitionError("SOURCE_HTTP_FAILED", `Original-source request returned HTTP ${response.status}.`);
    if (!response.body.length || response.body.length > maxBytes) throw new OriginalSourceAcquisitionError("SOURCE_DOCUMENT_TOO_LARGE", "Original-source document is empty or exceeds the configured size limit.");
    const contentType = response.headers["content-type"]?.toLowerCase() || "";
    const finalUrl = canonicalResearchUrl(current.toString());
    if (input.archive) {
      if (requestedUrl !== finalUrl || !pmcArchiveIdentity(finalUrl)) {
        throw new OriginalSourceAcquisitionError("REQUIRED_SOURCE_IDENTITY_MISMATCH", "Required archive identity changed.");
      }
      const encoding = response.headers["content-encoding"]?.trim().toLowerCase() || "identity";
      const sha256 = input.archive.documentSha256;
      const selection = input.archive.selection;
      const decoded = decodePmcArchiveText({ url: finalUrl, downloaded: response.body, documentSha256: sha256, encoding, selection });
      const sourceId = pmcArchiveSourceId(finalUrl, sha256);
      const archive = { decoded, receipt: { format: PMC_TEXT_FORMAT, ...selection,
        encoding: encoding as "identity" | "gzip", downloadedBase64: response.body.toString("base64") } };
      const provenance: OriginalSourceAcquisitionProvenance = { sourceId, requestedUrl, finalUrl, redirectChain,
        acquiredAt: (input.now ?? (() => new Date().toISOString()))(), contentType, byteLength: response.body.length, sha256, transport: "pinned_https" };
      return { document: { sourceId, url: finalUrl, content: decoded.text, acquisition: "trusted_fetch" as const,
        authority: input.authority, expectedSha256: selection.decodedSha256, contentType: "text/plain; charset=utf-8" }, provenance, archive };
    }
    const content = decodeDocument(response.body, contentType);
    const sha256 = createHash("sha256").update(content).digest("hex");
    const provenance: OriginalSourceAcquisitionProvenance = { sourceId: input.source.sourceId, requestedUrl, finalUrl, redirectChain, acquiredAt: (input.now ?? (() => new Date().toISOString()))(), contentType, byteLength: response.body.length, sha256, transport: "pinned_https" };
    return { document: { sourceId: input.source.sourceId, url: finalUrl, content, acquisition: "trusted_fetch" as const, authority: input.authority, expectedSha256: sha256, contentType }, provenance };
  }
  throw new OriginalSourceAcquisitionError("SOURCE_REDIRECT_REJECTED", "Original-source redirect limit exceeded.");
}

async function htmlCapturePath(captureSha256: string) {
  const directory = process.env.VELTO_ORIGINAL_HTML_CAPTURE_DIR;
  if (!directory || !isAbsolute(directory) || !/^[a-f\d]{64}$/u.test(captureSha256)) {
    throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_STORE_INVALID");
  }
  const info = await lstat(directory);
  if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) {
    throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_STORE_INVALID");
  }
  return join(directory, captureSha256 + ".json");
}

/** Trusted operator entry point. Capture through the existing pinned HTTPS transport. */
export async function captureOriginalSourceHtml(url: string) {
  const canonicalUrl = canonicalResearchUrl(url);
  const fetched = await acquireOriginalSourceDocument({
    source: { url: canonicalUrl, sourceId: `web:${canonicalUrl}` },
    authority: "unknown", maxBytes: HTML_CAPTURE_LIMIT, maxRedirects: 0, signal: AbortSignal.timeout(15_000),
  });
  const { finalUrl, acquiredAt, contentType, sha256, byteLength } = fetched.provenance;
  const bytes = Buffer.from(fetched.document.content, "utf8");
  if (finalUrl !== canonicalUrl || bytes.length !== byteLength) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  const capture: HtmlSourceCapture = { format: HTML_CAPTURE_FORMAT, url: finalUrl, acquiredAt, contentType,
    documentSha256: sha256, downloadedBase64: bytes.toString("base64") };
  const artifact = serializeHtmlSourceCapture(capture);
  const captureSha256 = createHash("sha256").update(artifact).digest("hex");
  const document = rehydrateHtmlSourceCapture(finalUrl, sha256, { ...capture, captureSha256 });
  const passages = readOriginalSourceHtmlBlocks(document);
  if (!passages.length) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  await writeFile(await htmlCapturePath(captureSha256), artifact, { flag: "wx", mode: 0o600 });
  return { url: finalUrl, acquiredAt, documentSha256: sha256, captureSha256, byteLength, passages };
}

async function loadHtmlSourceCapture(url: string, documentSha256: string, captureSha256: string, format: HtmlCaptureFormat = HTML_CAPTURE_FORMAT) {
  const fd = await open(await htmlCapturePath(captureSha256), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0 ||
        info.size < 1 || info.size > (format === HTML_CAPTURE_V2_FORMAT ? HTML_CAPTURE_V2_ARTIFACT_LIMIT : HTML_CAPTURE_ARTIFACT_LIMIT)) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0);
    const artifact = buffer.subarray(0, bytesRead);
    if (bytesRead !== info.size || createHash("sha256").update(artifact).digest("hex") !== captureSha256) {
      throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
    }
    const capture = JSON.parse(artifact.toString("utf8")) as HtmlSourceCapture | HtmlSourceCaptureV2;
    if (capture?.format !== format || !matchesPinnedHtmlCaptureUrl(url, capture.url)) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
    if (format === HTML_CAPTURE_V2_FORMAT && !Buffer.from(serializeHtmlSourceCapture(capture), "utf8").equals(artifact)) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
    const htmlCapture: HtmlCaptureReceipt = { ...capture, captureSha256 };
    const document = rehydrateHtmlSourceCapture(capture.url, documentSha256, htmlCapture);
    return { document, htmlCapture, archive: undefined, provenance: {
      sourceId: document.sourceId, requestedUrl: capture.url, finalUrl: capture.url, redirectChain: [], acquiredAt: capture.acquiredAt,
      contentType: capture.contentType, byteLength: Buffer.byteLength(document.content), sha256: documentSha256,
      transport: "pinned_https" as const,
    } };
  } finally {
    await fd.close();
  }
}

/** Prepare explicitly located blocks before starting a new review. */
export async function acquireRequiredOriginalSourcePassages(
  input: Parameters<typeof acquireOriginalSourceDocument>[0] & {
    expectedDocumentSha256: string;
    blockLocators: readonly OriginalSourceTextRange[];
    archiveSelection?: PmcTextSelection;
    captureSha256?: string;
    captureFormat?: HtmlCaptureFormat;
  },
) {
  const { expectedDocumentSha256, blockLocators, archiveSelection, captureSha256, captureFormat, ...request } = input;
  if (captureFormat !== undefined && (!captureSha256 || (captureFormat !== HTML_CAPTURE_FORMAT && captureFormat !== HTML_CAPTURE_V2_FORMAT))) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  if (!/^[a-f\d]{64}$/u.test(expectedDocumentSha256) ||
      blockLocators.length === 0 || blockLocators.length > 8 ||
      new Set(blockLocators.map(({ start }) => start)).size !== blockLocators.length) {
    throw new OriginalSourceAcquisitionError("REQUIRED_SOURCE_SELECTION_INVALID", "Required original-source selection is invalid.");
  }
  if (Boolean(archiveSelection) !== Boolean(pmcArchiveIdentity(canonicalResearchUrl(request.source.url)))) {
    throw new OriginalSourceAcquisitionError("PMC_ARCHIVE_SELECTION_INVALID", "An archive selection must name the versioned text format and DOI.");
  }
  if (captureSha256 && archiveSelection) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  if (request.signal?.aborted) throw new OriginalSourceAcquisitionError("SOURCE_FETCH_ABORTED", "Original-source acquisition was cancelled.");
  const result = captureSha256
    ? await loadHtmlSourceCapture(canonicalResearchUrl(request.source.url), expectedDocumentSha256, captureSha256, captureFormat)
    : { ...await acquireOriginalSourceDocument({ ...request,
      archive: archiveSelection ? { documentSha256: expectedDocumentSha256, selection: archiveSelection } : undefined }),
      htmlCapture: undefined };
  if (request.signal?.aborted) throw new OriginalSourceAcquisitionError("SOURCE_FETCH_ABORTED", "Original-source acquisition was cancelled.");
  if (result.provenance.finalUrl !== result.provenance.requestedUrl) {
    throw new OriginalSourceAcquisitionError("REQUIRED_SOURCE_IDENTITY_MISMATCH", "Required original-source URL changed.");
  }
  if (result.provenance.sha256 !== expectedDocumentSha256) {
    throw new OriginalSourceAcquisitionError("REQUIRED_SOURCE_DIGEST_MISMATCH", "Required original-source bytes changed. Refresh the passage selection.");
  }
  if (result.archive) {
    const { decoded } = result.archive;
    const passages = blockLocators.map(locator => ({
      locator,
      text: readPmcArchivePassage(decoded, locator.start, locator.end),
    }));
    return { ...result, passages };
  }
  const blocks = readOriginalSourceHtmlBlocks(result.document);
  const passages = blockLocators.map(({ start, end, unit }) => {
    const block = blocks.find(({ locator }) => locator.start === start && locator.end === end && locator.unit === unit);
    if (!block) {
      throw new OriginalSourceAcquisitionError("REQUIRED_SOURCE_BLOCK_NOT_FOUND", "Required original-source passage could not be recovered exactly.");
    }
    return block;
  });
  return { ...result, passages };
}

export const acquireRequiredOriginalSourceHtmlPassages = acquireRequiredOriginalSourcePassages;

export async function prepareRequiredOriginalSources(
  intent: CreatorResearchIntent | undefined,
  acquire = acquireRequiredOriginalSourcePassages,
) {
  const sources: ResearchSource[] = [];
  const receipts: RequiredOriginalSourceReceipt[] = [];
  const plans = readRequiredOriginalSourceBlockPlans(intent);
  const signal = AbortSignal.timeout(25_000);
  for (const { url, sha256, archiveSelection, captureSha256, captureFormat, blockLocators } of plans) {
    const host = new URL(url).hostname;
    const source: ResearchSource = {
      sourceId: `web:${url}`, adapterId: "web", mediaKind: "document",
      url, externalId: url, title: host, publisher: host, author: null, publishedAt: null,
      language: null, summary: null, thumbnailUrl: null, durationSec: null, metrics: {}, sourceMetadata: {},
    };
    const acquired = await acquire({
      source, authority: "unknown", expectedDocumentSha256: sha256, blockLocators, archiveSelection, captureSha256,
      ...(captureFormat ? { captureFormat } : {}), signal, maxBytes: 1024 * 1024, timeoutMs: 8_000,
    });
    if (acquired.archive) {
      source.sourceId = acquired.document.sourceId;
      source.title = acquired.archive.decoded.title;
      source.publisher = acquired.archive.decoded.journal;
      source.sourceMetadata.originalSourceRepository = "NCBI PubMed Central";
    }
    if (acquired.htmlCapture) {
      source.sourceId = acquired.document.sourceId;
      source.url = acquired.document.url;
      source.externalId = acquired.document.url;
    }
    const html = acquired.archive ? null : parse(acquired.document.content).childNodes.find((node) => node.nodeName === "html");
    const head = html && "childNodes" in html ? html.childNodes.find((node) => node.nodeName === "head") : null;
    const title = head && "childNodes" in head ? head.childNodes.find((node) => node.nodeName === "title") : null;
    const titleText = title && "childNodes" in title ? title.childNodes.find((node) => node.nodeName === "#text") : null;
    if (titleText && "value" in titleText) source.title = titleText.value.replace(/\s+/gu, " ").trim().slice(0, 500) || host;
    let summary = "";
    const blocks = acquired.passages.toSorted((a, b) => a.locator.start - b.locator.start).map(({ text, locator }) => {
      if (text.length < 24 || text.length > 2_000) throw new Error("REQUIRED_ORIGINAL_SOURCE_BLOCK_SIZE");
      const start = summary.length + (summary ? 1 : 0);
      summary += (summary ? " " : "") + text;
      if (acquired.archive) {
        return { start, end: summary.length, rawStart: locator.start, rawEnd: locator.end,
          sha256: createHash("sha256").update(text).digest("hex") };
      }
      const evidence = {
        evidenceId: `${source.sourceId}:${locator.start}`,
        sourceId: source.sourceId, excerpt: text, contextNote: null,
        locator: { section: null, page: null, timecodeStartSec: null, timecodeEndSec: null },
      };
      const receipt = verifyOriginalSourceEvidence({ source, evidence, document: acquired.document, htmlBlock: locator });
      if (receipt.state !== "source_verified" || !receipt.htmlProjection ||
          receipt.sourceDocumentFingerprint !== sha256 || receipt.passageDigest !== receipt.htmlProjection.blockTextSha256) {
        throw new Error("REQUIRED_ORIGINAL_SOURCE_BLOCK_UNVERIFIED");
      }
      return { start, end: summary.length, rawStart: locator.start, rawEnd: locator.end, sha256: receipt.passageDigest };
    });
    // At most eight complete 2,000-unit source blocks plus seven separators.
    // Downstream receipt-bound validation remains mandatory.
    if (summary.length > 16_007) throw new Error("REQUIRED_ORIGINAL_SOURCE_SUMMARY_LIMIT");
    source.summary = summary;
    sources.push(source);
    receipts.push({ sourceId: source.sourceId, url: source.url, documentSha256: sha256, blocks,
      ...(acquired.archive ? { representation: acquired.archive.receipt } : {}),
      ...(acquired.htmlCapture ? { htmlCapture: acquired.htmlCapture } : {}) });
  }
  return { sources, receipts };
}
