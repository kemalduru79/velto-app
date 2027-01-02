import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,writeFile,rm,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createJiti} from "jiti";
const root=process.cwd();
const load=createJiti(import.meta.url,{interopDefault:true,fsCache:false,moduleCache:false,
 alias:{"@":root,"server-only":root+"/lib/creator/projectState.ts"}}).import;
const rep=await load(root+"/lib/research/originalSourceRepresentation.ts");
const acq=await load(root+"/lib/research/originalSourceAcquisition.server.ts");
const evidence=await load(root+"/lib/research/originalSourceEvidence.ts");
const cat=await load(root+"/lib/research/editorialEvidenceSpanCatalog.ts");
const intentModule=await load(root+"/lib/research/creatorResearchIntent.ts");
const sha=b=>createHash("sha256").update(b).digest("hex");
let checks=0, network=0;
const check=async(name,f)=>{await f();checks++;console.log("PASS:",name);};

// Strict PMC section-heading aliases used by published Frontiers text archives.
const pmcUrl="https://pmc-oa-opendata.s3.amazonaws.com/PMC123456.1/PMC123456.1.txt";
const pmcDoi="10.1234/offline";
const pmcParagraph="This complete paragraph is an offline fixture for the archived representation contract.";
const pmcDocument=heading=>Buffer.from([
  "\nJOURNAL INFORMATION\n==============================\nNLM Title Abbreviation: Fixture",
  "Fixture Journal",
  "Publisher: Fixture",
  "ARTICLE INFORMATION\n==============================\nPMCID: PMC123456\nArticle version: 1\nDOI: "+pmcDoi,
  "Fixture Article",
  "License URL: https://creativecommons.org/licenses/by/4.0/"
].join("\n\n")+"\n\u009f==============================\u009f\n\n"+pmcParagraph+"\n\n"+heading+"\n\nAvailability details.\n\nReferences\n\nReference details.\n");
const pmcInput=downloaded=>({url:pmcUrl,downloaded,documentSha256:sha(downloaded),encoding:"identity",selection:{decodedSha256:sha(downloaded),doi:pmcDoi}});
for(const heading of ["Data availability","Data availability statement","Data Availability Statement"]){
  await check("PMC exact heading: "+heading,()=>{
    const decoded=rep.decodePmcArchiveText(pmcInput(pmcDocument(heading)));
    const from=decoded.text.indexOf(pmcParagraph);
    assert.equal(rep.readPmcArchivePassage(decoded,from,from+pmcParagraph.length),pmcParagraph);
  });
}
await check("PMC non-heading and missing heading fail closed",()=>{
  for(const heading of ["Data availability statement notes","Data availability statement: see elsewhere","Unrelated heading"])
    assert.throws(()=>rep.decodePmcArchiveText(pmcInput(pmcDocument(heading))),/PMC_ARCHIVE_FULL_TEXT_INVALID/);
});
await check("PMC identity, digest, license and passage validation unchanged",()=>{
  const input=pmcInput(pmcDocument("Data Availability Statement"));
  assert.throws(()=>rep.decodePmcArchiveText({...input,documentSha256:"0".repeat(64)}),/REQUIRED_SOURCE_DIGEST_MISMATCH/);
  assert.throws(()=>rep.decodePmcArchiveText({...input,selection:{...input.selection,decodedSha256:"0".repeat(64)}}),/PMC_ARCHIVE_DECODED_DIGEST_MISMATCH/);
  assert.throws(()=>rep.decodePmcArchiveText({...input,selection:{...input.selection,doi:"10.1234/wrong"}}),/PMC_ARCHIVE_IDENTITY_MISMATCH/);
  const wrongLicense=Buffer.from(input.downloaded.toString().replace("licenses/by/4.0/","licenses/by-nc/4.0/"));
  assert.throws(()=>rep.decodePmcArchiveText(pmcInput(wrongLicense)),/PMC_ARCHIVE_LICENSE_UNSUPPORTED/);
  const decoded=rep.decodePmcArchiveText(input),from=decoded.text.indexOf(pmcParagraph);
  assert.throws(()=>rep.readPmcArchivePassage(decoded,from+1,from+pmcParagraph.length),/REQUIRED_SOURCE_BLOCK_NOT_FOUND/);
});

const denied=async()=>{network++;throw Error("OFFLINE_NETWORK_DENIED");};
globalThis.fetch=denied;
const acquire=input=>acq.acquireRequiredOriginalSourcePassages({...input,resolve:denied,request:denied});
const url="https://example.test/research";
const acquiredAt="2026-12-10T00:00:00.000Z";
const para="This independently located paragraph is an authored offline fixture, not an empirical result.";
const para2="A second bounded paragraph makes the source-specific offset and span identity observable.";
const raw=Buffer.from("<!doctype html><html><head><title>Offline fixture</title></head><body><script>"+"x".repeat(350*1024)+"</script><p>"+para+"</p><p>"+para2+"</p></body></html>");
const docSha=sha(raw);
const receipt=rep.createHtmlSourceCaptureV2(raw,{url,acquiredAt,documentSha256:docSha});
const artifact=rep.serializeHtmlSourceCapture(receipt);
const doc=rep.rehydrateHtmlSourceCapture(url,docSha,receipt);
const format=rep.HTML_CAPTURE_V2_FORMAT;
const blocks=evidence.readOriginalSourceHtmlBlocks(doc).filter(b=>[para,para2].includes(b.text));
assert.equal(blocks.length,2);
const loc=blocks.map(x=>x.locator);
const sourceId=rep.htmlCaptureSourceId(url,receipt.captureSha256,format);
const makeIntent=(f,hash=receipt.captureSha256)=>({version:"stage-5d2a-v1",
 researchBrief:"Required original sources: "+url+" Original-source blocks <"+url+"> "+docSha+" "+f+" "+hash+" "+loc.map(x=>x.start+"-"+x.end).join(","),
 comparisonQuestions:[],preferredSourceUrls:[],requiredSourceUrls:[url]});
const dir=await mkdtemp(join(tmpdir(),"velto-capture-v2-review-"));
process.env.VELTO_ORIGINAL_HTML_CAPTURE_DIR=dir;
const artifactPath=join(dir,receipt.captureSha256+".json");
await writeFile(artifactPath,artifact,{mode:0o600,flag:"wx"});
const base={source:{sourceId:"web:"+url,url},authority:"unknown",expectedDocumentSha256:docSha,blockLocators:loc,captureSha256:receipt.captureSha256};
try {
 await check("v1 raw and artifact limits unchanged",()=>{assert.equal(rep.HTML_CAPTURE_LIMIT,256*1024);assert.equal(rep.HTML_CAPTURE_ARTIFACT_LIMIT,Math.ceil(256*1024/3)*4+2048);});
 await check("v2 large raw bytes exact",()=>{assert(raw.length>rep.HTML_CAPTURE_LIMIT);assert.equal(doc.content,raw.toString("utf8"));assert.equal(doc.sourceId,sourceId);});
 await check("v2 format selected explicitly",()=>{const p=intentModule.readRequiredOriginalSourceBlockPlans(makeIntent(format));assert.equal(p[0].captureFormat,format);assert.equal(p[0].captureSha256,receipt.captureSha256);});
 await check("legacy v1 plan shape remains unchanged",()=>{const p=intentModule.readRequiredOriginalSourceBlockPlans(makeIntent("html-capture-v1"));assert.equal(Object.hasOwn(p[0],"captureFormat"),false);});
 await check("unknown format denied",()=>assert.throws(()=>intentModule.readRequiredOriginalSourceBlockPlans(makeIntent("html-capture-v3"))));
 await check("v2 artifact cannot be loaded with implicit v1",()=>assert.rejects(acquire(base),/REQUIRED_SOURCE_HTML_CAPTURE_INVALID/));
 await check("v2 artifact cannot be loaded with explicit v1",()=>assert.rejects(acquire({...base,captureFormat:"html-capture-v1"}),/REQUIRED_SOURCE_HTML_CAPTURE_INVALID/));
 await check("explicit v2 requires capture digest",()=>assert.rejects(acquire({...base,captureFormat:format,captureSha256:undefined}),/REQUIRED_SOURCE_HTML_CAPTURE_INVALID/));
 await check("exact v2 file loader and original HTML extractor",async()=>{const r=await acquire({...base,captureFormat:format});assert.equal(r.document.sourceId,sourceId);assert.deepEqual(r.passages,blocks);});
 await check("wrong raw offset denied, no network fallback",()=>assert.rejects(acquire({...base,captureFormat:format,blockLocators:[{...loc[0],start:loc[0].start+1}]}),/Required original-source passage/));
 await check("wrong document digest denied",()=>assert.rejects(acquire({...base,captureFormat:format,expectedDocumentSha256:"f".repeat(64)}),/REQUIRED_SOURCE_HTML_CAPTURE_INVALID/));
 const out=await acq.prepareRequiredOriginalSources(makeIntent(format),acquire);
 const normalized=cat.normalizeRequiredOriginalSourceReceipts(out.receipts,out.sources);
 await check("actual production preparation and normalized v2 receipt preserve identity",()=>{assert.equal(out.sources.length,1);assert.equal(out.sources[0].sourceId,sourceId);assert.equal(out.sources[0].summary,para+" "+para2);assert.deepEqual(normalized[0].htmlCapture,receipt);assert.equal(normalized[0].blocks.length,2);});
 await check("production evidence catalog creates two exact source-owned spans",()=>{const c=cat.createEditorialEvidenceSpanCatalog(out.sources,normalized);assert.equal(c.spans.length,2);assert(c.spans.every(s=>s.sourceId===sourceId));assert.deepEqual(c.spans.map(s=>s.text),[para,para2]);});
 await check("receipt cannot be relabeled as another source",()=>{const mutated=structuredClone(out.receipts);mutated[0].sourceId=rep.htmlCaptureSourceId(url,receipt.captureSha256);assert.throws(()=>cat.normalizeRequiredOriginalSourceReceipts(mutated,out.sources));});
 await check("altered source summary and offsets rejected",()=>{const changed=structuredClone(out.sources);changed[0].summary=changed[0].summary.replace("fixture","fiction");assert.throws(()=>cat.normalizeRequiredOriginalSourceReceipts(out.receipts,changed));const r=structuredClone(out.receipts);r[0].blocks[0].rawStart++;assert.throws(()=>cat.normalizeRequiredOriginalSourceReceipts(r,out.sources));});
 const seal=r=>({...r,captureSha256:sha(rep.serializeHtmlSourceCapture(r))});
 for(const [name,mutate] of [
  ["wrong compressed digest",r=>r.compressedSha256="0".repeat(64)],
  ["base64 noncanonical",r=>r.compressedBase64+="\n"],
  ["incorrect declared size",r=>r.byteLength--],
  ["oversized declared size",r=>r.byteLength=rep.HTML_CAPTURE_V2_RAW_LIMIT+1],
  ["wrong encoding",r=>r.encoding="gzip"],
  ["unknown key",r=>r.extra=true],
  ["wrong timestamp",r=>r.acquiredAt="2026-12-10"],
  ["wrong source URL",r=>r.url="https://example.test/other"],
  ["compressed trailing bytes",r=>{const b=Buffer.concat([Buffer.from(r.compressedBase64,"base64"),Buffer.from([0])]);r.compressedBase64=b.toString("base64");r.compressedSha256=sha(b);}],
  ["concatenated stream",r=>{const b=Buffer.from(r.compressedBase64,"base64");const c=Buffer.concat([b,b]);r.compressedBase64=c.toString("base64");r.compressedSha256=sha(c);}],
 ]) await check(name+" rejected even with recomputed outer seal",()=>{const r=structuredClone(receipt);mutate(r);assert.throws(()=>rep.rehydrateHtmlSourceCapture(url,docSha,seal(r)));});
 await check("oversized decompression source rejected at construction",()=>{const b=Buffer.alloc(rep.HTML_CAPTURE_V2_RAW_LIMIT+1,120);assert.throws(()=>rep.createHtmlSourceCaptureV2(b,{url,acquiredAt,documentSha256:sha(b)}));});
 await check("invalid UTF8 rejected",()=>{const b=Buffer.from([0xff,0xfe]);assert.throws(()=>rep.createHtmlSourceCaptureV2(b,{url,acquiredAt,documentSha256:sha(b)}));});
 await check("v1 bytes and source identity unchanged",()=>{const b=Buffer.from("<p>"+para+"</p>");const d=sha(b);const v1={format:"html-capture-v1",url,acquiredAt,contentType:"text/html; charset=utf-8",documentSha256:d,downloadedBase64:b.toString("base64")};assert.equal(rep.serializeHtmlSourceCapture(v1),JSON.stringify(v1));const h=sha(JSON.stringify(v1));assert.equal(rep.rehydrateHtmlSourceCapture(url,d,{...v1,captureSha256:h}).sourceId,"web:"+url+"#html-capture-v1:"+h);});
 await check("symlink store leaf cannot be loaded",async()=>{await rm(artifactPath);const other=join(dir,"other.json");await writeFile(other,artifact,{mode:0o600});await symlink(other,artifactPath);await assert.rejects(acquire({...base,captureFormat:format}));});
 await check("no network or provider calls",()=>assert.equal(network,0));
 console.log("M2_HTML_CAPTURE_V2_PRODUCTION_PATH_OFFLINE="+checks+"/"+checks+" PASS");
 console.log("SYNTHETIC_LARGE_HTML_ONLY; ACTUAL_FROZEN_PACKET_REBUILD_PENDING; NO_LIVE_ACQUISITION");
} finally {delete process.env.VELTO_ORIGINAL_HTML_CAPTURE_DIR;await rm(dir,{recursive:true,force:true});}
