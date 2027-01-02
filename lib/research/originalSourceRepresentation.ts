import { createHash } from "node:crypto";
import { gunzipSync, deflateRawSync, inflateRawSync } from "node:zlib";

export const PMC_TEXT_FORMAT = "pmc-cloud-text-v1" as const;
export const PMC_TEXT_LIMIT = 256 * 1024;

export type PmcTextSelection = { decodedSha256: string; doi: string };
export type PmcTextReceipt = PmcTextSelection & {
  format: typeof PMC_TEXT_FORMAT;
  encoding: "identity" | "gzip";
  downloadedBase64: string;
};

const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const digestPattern = /^[a-f\d]{64}$/u;
const doiPattern = /^10\.\d{4,9}\/[a-z0-9._;()/:%+-]+$/iu;

export function pmcArchiveIdentity(url: string) {
  const match = /^https:\/\/pmc-oa-opendata\.s3\.amazonaws\.com\/(PMC[1-9]\d{0,11})\.([1-9]\d{0,5})\/\1\.\2\.txt$/u.exec(url);
  return match ? { pmcid: match[1], version: match[2] } : null;
}

export function pmcArchiveSourceId(url: string, documentSha256: string) {
  return `web:${url}#${PMC_TEXT_FORMAT}:${documentSha256}`;
}

export function decodePmcArchiveText(input: {
  url: string;
  downloaded: Buffer;
  documentSha256: string;
  encoding: string;
  selection: PmcTextSelection;
}) {
  const identity = pmcArchiveIdentity(input.url);
  const { downloaded, documentSha256, encoding, selection } = input;
  if (!identity || !doiPattern.test(selection.doi) || !digestPattern.test(selection.decodedSha256)) {
    throw new Error("PMC_ARCHIVE_SELECTION_INVALID");
  }
  if (!downloaded.length || downloaded.length > PMC_TEXT_LIMIT) throw new Error("PMC_ARCHIVE_SIZE_LIMIT");
  if (digest(downloaded) !== documentSha256) throw new Error("REQUIRED_SOURCE_DIGEST_MISMATCH");
  if (encoding !== "identity" && encoding !== "gzip") throw new Error("PMC_ARCHIVE_ENCODING_UNSUPPORTED");
  const gzip = downloaded[0] === 0x1f && downloaded[1] === 0x8b;
  if (gzip !== (encoding === "gzip")) throw new Error("PMC_ARCHIVE_ENCODING_MISMATCH");
  let decoded: Buffer;
  try {
    decoded = gzip ? gunzipSync(downloaded, { maxOutputLength: PMC_TEXT_LIMIT }) : downloaded;
  } catch {
    throw new Error("PMC_ARCHIVE_GZIP_INVALID_OR_OVERSIZED");
  }
  if (!decoded.length || decoded.length > PMC_TEXT_LIMIT) throw new Error("PMC_ARCHIVE_SIZE_LIMIT");
  if (digest(decoded) !== selection.decodedSha256) throw new Error("PMC_ARCHIVE_DECODED_DIGEST_MISMATCH");
  const text = decoded.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(decoded) || text.includes("\0")) throw new Error("PMC_ARCHIVE_TEXT_INVALID");

  const separator = text.indexOf("\n\u009f==============================\u009f\n");
  const endHeader = separator + "\n\u009f==============================\u009f\n".length;
  const header = text.slice(0, separator);
  const lines = header.split("\n");
  const field = (name: string) => {
    const matches = lines.filter(line => line.startsWith(name + ": "));
    return matches.length === 1 ? matches[0].slice(name.length + 2) : null;
  };
  const body = text.slice(endHeader);
  if (!text.startsWith("\nJOURNAL INFORMATION\n==============================\n") ||
      !header.includes("\nARTICLE INFORMATION\n==============================\n") ||
      separator < 0 || !body.includes("\nReferences\n") || !(["Data availability", "Data availability statement", "Data Availability Statement"].some(heading => body.includes("\n" + heading + "\n")))) {
    throw new Error("PMC_ARCHIVE_FULL_TEXT_INVALID");
  }
  if (field("PMCID") !== identity.pmcid || field("Article version") !== identity.version ||
      field("DOI")?.toLowerCase() !== selection.doi.toLowerCase()) throw new Error("PMC_ARCHIVE_IDENTITY_MISMATCH");
  const license = field("License URL");
  if (!license || !/^https?:\/\/creativecommons\.org\/(?:licenses\/by\/4\.0|publicdomain\/zero\/1\.0)\/$/u.test(license)) {
    throw new Error("PMC_ARCHIVE_LICENSE_UNSUPPORTED");
  }
  const sections = header.split("\n\n", 6);
  const journal = sections[1]?.trim();
  const title = sections[4]?.trim();
  if (!title || title.length > 500 || title.includes("\n") ||
      !journal || journal.length > 500 || journal.includes("\n")) throw new Error("PMC_ARCHIVE_TITLE_INVALID");
  return { text, bodyStart: endHeader, title, journal };
}

export function readPmcArchivePassage(document: ReturnType<typeof decodePmcArchiveText>, start: number, end: number) {
  const text = document.text.slice(start, end);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < document.bodyStart ||
      end >= document.text.length || end - start < 24 || end - start > 2_000 ||
      document.text[start - 1] !== "\n" || document.text[end] !== "\n" ||
      /[\x00-\x1f\x7f-\x9f]/u.test(text) || text !== text.trim()) throw new Error("REQUIRED_SOURCE_BLOCK_NOT_FOUND");
  // Only the selected paragraph is projected for the existing summary contract.
  // The decoded-document digest and raw offsets bind the unmodified paragraph.
  return text.replace(/\s+/gu, " ");
}

export function rehydratePmcArchiveText(url: string, documentSha256: string, receipt: PmcTextReceipt) {
  if (!receipt || receipt.format !== PMC_TEXT_FORMAT || typeof receipt.doi !== "string" ||
      typeof receipt.decodedSha256 !== "string" || typeof receipt.downloadedBase64 !== "string" ||
      receipt.downloadedBase64.length > Math.ceil(PMC_TEXT_LIMIT / 3) * 4) throw new Error("PMC_ARCHIVE_RECEIPT_INVALID");
  const downloaded = Buffer.from(receipt.downloadedBase64, "base64");
  if (downloaded.toString("base64") !== receipt.downloadedBase64) throw new Error("PMC_ARCHIVE_RECEIPT_INVALID");
  return decodePmcArchiveText({ url, documentSha256, downloaded, encoding: receipt.encoding, selection: receipt });
}

export const HTML_CAPTURE_FORMAT = "html-capture-v1" as const;
export const HTML_CAPTURE_LIMIT = 256 * 1024;
export const HTML_CAPTURE_ARTIFACT_LIMIT = Math.ceil(HTML_CAPTURE_LIMIT / 3) * 4 + 2_048;

export type HtmlSourceCapture = {
  format: typeof HTML_CAPTURE_FORMAT;
  url: string;
  acquiredAt: string;
  contentType: string;
  documentSha256: string;
  downloadedBase64: string;
};

// Separate review-candidate format; v1 acquisition and limits are unchanged.
export const HTML_CAPTURE_V2_FORMAT = "html-capture-deflate-v2" as const;
export const HTML_CAPTURE_V2_RAW_LIMIT = 640 * 1024;
export const HTML_CAPTURE_V2_COMPRESSED_LIMIT = 128 * 1024;
export const HTML_CAPTURE_V2_ARTIFACT_LIMIT = Math.ceil(HTML_CAPTURE_V2_COMPRESSED_LIMIT / 3) * 4 + 4_096;
export type HtmlCaptureFormat = typeof HTML_CAPTURE_FORMAT | typeof HTML_CAPTURE_V2_FORMAT;
export type HtmlSourceCaptureV2 = {
  format: typeof HTML_CAPTURE_V2_FORMAT;
  url: string;
  acquiredAt: string;
  contentType: "text/html; charset=utf-8";
  documentSha256: string;
  byteLength: number;
  encoding: "deflate-raw";
  compressedSha256: string;
  compressedBase64: string;
};
export type HtmlCaptureReceipt = (HtmlSourceCapture | HtmlSourceCaptureV2) & { captureSha256: string };

export function serializeHtmlSourceCapture(capture: HtmlSourceCapture | HtmlSourceCaptureV2) {
  if (capture.format === HTML_CAPTURE_V2_FORMAT) {
    const { format, url, acquiredAt, contentType, documentSha256, byteLength, encoding, compressedSha256, compressedBase64 } = capture;
    return JSON.stringify({ format, url, acquiredAt, contentType, documentSha256, byteLength, encoding, compressedSha256, compressedBase64 });
  }
  const { format, url, acquiredAt, contentType, documentSha256, downloadedBase64 } = capture;
  return JSON.stringify({ format, url, acquiredAt, contentType, documentSha256, downloadedBase64 });
}

export function htmlCaptureSourceId(url: string, captureSha256: string, format: HtmlCaptureFormat = HTML_CAPTURE_FORMAT) {
  if (format !== HTML_CAPTURE_FORMAT && format !== HTML_CAPTURE_V2_FORMAT) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  return `web:${url}#${format}:${captureSha256}`;
}

/** The plan uses a canonical URL; a historical pinned HTML capture may retain
 * exactly one terminal path slash. No other aliases or redirects are accepted.
 * Callers must still verify the exact capture and document hashes and raw URL.
 */
export function matchesPinnedHtmlCaptureUrl(requestedUrl: string, capturedUrl: unknown): boolean {
  if (typeof capturedUrl !== "string") return false;
  if (capturedUrl === requestedUrl) return true;
  try {
    const requested = new URL(requestedUrl);
    return requested.protocol === "https:" && !requested.username && !requested.password &&
      !requested.search && !requested.hash && !requested.pathname.endsWith("/") &&
      requested.toString() === requestedUrl && capturedUrl === `${requestedUrl}/`;
  } catch {
    return false;
  }
}

export function rehydrateHtmlSourceCapture(url: string, documentSha256: string, receipt: HtmlCaptureReceipt) {
  if (receipt?.format === HTML_CAPTURE_V2_FORMAT) return rehydrateHtmlSourceCaptureV2(url, documentSha256, receipt);
  const invalid = () => new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  if (!receipt || receipt.format !== HTML_CAPTURE_FORMAT || receipt.url !== url ||
      receipt.documentSha256 !== documentSha256 || !digestPattern.test(documentSha256) ||
      typeof receipt.captureSha256 !== "string" || !digestPattern.test(receipt.captureSha256) ||
      typeof receipt.acquiredAt !== "string" || !Number.isFinite(Date.parse(receipt.acquiredAt)) ||
      new Date(receipt.acquiredAt).toISOString() !== receipt.acquiredAt ||
      typeof receipt.contentType !== "string" || receipt.contentType.length > 128 ||
      !/^text\/html(?:;|$)/iu.test(receipt.contentType) || typeof receipt.downloadedBase64 !== "string" ||
      receipt.downloadedBase64.length > Math.ceil(HTML_CAPTURE_LIMIT / 3) * 4 ||
      digest(serializeHtmlSourceCapture(receipt)) !== receipt.captureSha256) throw invalid();
  const parsedUrl = new URL(url);
  if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password || parsedUrl.hash || url.length > 296) throw invalid();
  const bytes = Buffer.from(receipt.downloadedBase64, "base64");
  if (!bytes.length || bytes.length > HTML_CAPTURE_LIMIT ||
      bytes.toString("base64") !== receipt.downloadedBase64 || digest(bytes) !== documentSha256) throw invalid();
  const content = bytes.toString("utf8");
  if (!content.trim() || !Buffer.from(content, "utf8").equals(bytes)) throw invalid();
  return { sourceId: htmlCaptureSourceId(url, receipt.captureSha256), url, content,
    acquisition: "trusted_fetch" as const, authority: "unknown" as const, expectedSha256: documentSha256, contentType: receipt.contentType };
}


/** Pure operator-side construction; no network acquisition or storage write. */
export function createHtmlSourceCaptureV2(bytes: Buffer, identity: {
  url: string;
  acquiredAt: string;
  documentSha256: string;
}): HtmlSourceCaptureV2 & { captureSha256: string } {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > HTML_CAPTURE_V2_RAW_LIMIT ||
      digest(bytes) !== identity.documentSha256) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  const compressed = deflateRawSync(bytes, { level: 9 });
  if (!compressed.length || compressed.length > HTML_CAPTURE_V2_COMPRESSED_LIMIT) throw new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  const capture: HtmlSourceCaptureV2 = {
    format: HTML_CAPTURE_V2_FORMAT, url: identity.url, acquiredAt: identity.acquiredAt,
    contentType: "text/html; charset=utf-8", documentSha256: identity.documentSha256,
    byteLength: bytes.length, encoding: "deflate-raw", compressedSha256: digest(compressed),
    compressedBase64: compressed.toString("base64"),
  };
  const receipt = { ...capture, captureSha256: digest(serializeHtmlSourceCapture(capture)) };
  rehydrateHtmlSourceCaptureV2(identity.url, identity.documentSha256, receipt);
  return receipt;
}

function rehydrateHtmlSourceCaptureV2(url: string, documentSha256: string,
  receipt: HtmlSourceCaptureV2 & { captureSha256: string }) {
  const invalid = () => new Error("REQUIRED_SOURCE_HTML_CAPTURE_INVALID");
  if (Object.keys(receipt).length !== 10 ||
      receipt.format !== HTML_CAPTURE_V2_FORMAT || receipt.url !== url ||
      typeof url !== "string" || url.length > 296 ||
      typeof documentSha256 !== "string" || !digestPattern.test(documentSha256) ||
      receipt.documentSha256 !== documentSha256 ||
      typeof receipt.captureSha256 !== "string" || !digestPattern.test(receipt.captureSha256) ||
      typeof receipt.acquiredAt !== "string" || !Number.isFinite(Date.parse(receipt.acquiredAt)) ||
      new Date(receipt.acquiredAt).toISOString() !== receipt.acquiredAt ||
      receipt.contentType !== "text/html; charset=utf-8" || receipt.encoding !== "deflate-raw" ||
      !Number.isSafeInteger(receipt.byteLength) || receipt.byteLength < 1 || receipt.byteLength > HTML_CAPTURE_V2_RAW_LIMIT ||
      typeof receipt.compressedSha256 !== "string" || !digestPattern.test(receipt.compressedSha256) ||
      typeof receipt.compressedBase64 !== "string" ||
      receipt.compressedBase64.length > Math.ceil(HTML_CAPTURE_V2_COMPRESSED_LIMIT / 3) * 4) throw invalid();
  const parsedUrl = new URL(url);
  if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password || parsedUrl.hash || parsedUrl.href !== url) throw invalid();
  const artifact = serializeHtmlSourceCapture(receipt);
  if (Buffer.byteLength(artifact) > HTML_CAPTURE_V2_ARTIFACT_LIMIT || digest(artifact) !== receipt.captureSha256) throw invalid();
  const compressed = Buffer.from(receipt.compressedBase64, "base64");
  if (!compressed.length || compressed.length > HTML_CAPTURE_V2_COMPRESSED_LIMIT ||
      compressed.toString("base64") !== receipt.compressedBase64 || digest(compressed) !== receipt.compressedSha256) throw invalid();
  let bytes: Buffer;
  try {
    // Node's info mode reports consumed compressed bytes; do not accept trailing
    // or concatenated streams. The cast is confined to the verified API result.
    const result = inflateRawSync(compressed, { maxOutputLength: receipt.byteLength, info: true }) as unknown as
      { buffer: Buffer; engine: { bytesWritten: number } };
    if (!Buffer.isBuffer(result.buffer) || result.engine.bytesWritten !== compressed.length) throw invalid();
    bytes = result.buffer;
  } catch { throw invalid(); }
  if (bytes.length !== receipt.byteLength || digest(bytes) !== documentSha256) throw invalid();
  const content = bytes.toString("utf8");
  if (!content.trim() || content.includes("\0") || !Buffer.from(content, "utf8").equals(bytes)) throw invalid();
  return { sourceId: htmlCaptureSourceId(url, receipt.captureSha256, receipt.format), url, content,
    acquisition: "trusted_fetch" as const, authority: "unknown" as const, expectedSha256: documentSha256, contentType: receipt.contentType };
}
