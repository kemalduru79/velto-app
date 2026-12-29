import {
  createResearchClaimEvidenceGraph,
  researchClaimRequiresEvidence,
  type ResearchClaimEvidenceGraph,
} from "../research/claimEvidenceGraph.ts";
import { resolveClaimAuthority } from "../research/claimAuthorityResolver.ts";
import type { ResearchSourceAssessment } from "../research/sourceAssessment.ts";
import type { RequiredOriginalSourceReceipt } from "../research/editorialEvidenceSpanCatalog.ts";
import type { ResearchSource } from "../research/sourceContract.ts";

export const EDITORIAL_GROUNDING_POLICY = "creator-editorial-full-passage-v2";
export const MATERIAL_GROUNDING_POLICY = "creator-editorial-source-bound-components-v1";
export const EDITORIAL_GROUNDING_VERDICTS = [
  "full", "partial", "unsupported", "needs_review",
] as const;
type Verdict = typeof EDITORIAL_GROUNDING_VERDICTS[number];

type GroundingPair = {
  claimId: string;
  evidenceId: string;
  text: string;
  claimType: string;
  propositionKind: string | null;
  origin: { attributedEntity: string | null; referencedWork: string | null } | null;
  source: { id: string; url: string; title: string; author: string | null; publisher: string };
  excerpt: string;
  original?: { documentSha256: string; start: number; end: number; passageSha256: string; noteEvidenceIds: string[] };
};

export type CreatorScriptBuildEditorialGroundingInput = {
  policy: typeof EDITORIAL_GROUNDING_POLICY | typeof MATERIAL_GROUNDING_POLICY;
  pairs: GroundingPair[];
};

export type CreatorScriptBuildEditorialGroundingExecutor = (
  input: CreatorScriptBuildEditorialGroundingInput,
  operationId: string,
  fixedRecovery?: FixedEditorialRecoveryContext,
) => Promise<unknown>;

const pairKey = (claimId: string, evidenceId: string) => JSON.stringify([claimId, evidenceId]);
const compact = (text: string) => text.replace(/\s+/gu, " ").trim();
const invalid = () => new Error("CREATOR_SCRIPT_BUILD_PREFREEZE_GROUNDING_RESPONSE_INVALID");

const OMISSION_MARKER = /…|(?:\.\s*){3}/u;

/** Gapped search highlights are discovery context until a continuous passage is verified. */
function isOmissionMarkedHighlight(source: ResearchSource, excerpt: string) {
  if (source.sourceMetadata.verifiedPassageAuthority !== "exa-source-highlight-v1") return false;
  if (OMISSION_MARKER.test(excerpt)) return true;
  const matchingHighlights = Object.entries(source.sourceMetadata).flatMap(([key, value]) =>
    /^verifiedPassage[1-4]$/u.test(key) && typeof value === "string" &&
    compact(value).includes(compact(excerpt)) ? [value] : []);
  return matchingHighlights.length > 0 && matchingHighlights.every(text => OMISSION_MARKER.test(text));
}

type OriginalTable = {
  columns: Array<[string, number]>;
  rows: string[][];
  notes?: Array<{ start: number; end: number; sha256: string; cells: Array<[number, number]> }>;
};

export function readEditorialOriginalTable(excerpt: string): OriginalTable | null {
  if (!excerpt.startsWith('{"columns":')) return null;
  const table = JSON.parse(excerpt) as OriginalTable;
  if (!Array.isArray(table.columns) || !Array.isArray(table.rows)) throw invalid();
  return table;
}

function originalTable(pair: GroundingPair) {
  return pair.original ? readEditorialOriginalTable(pair.excerpt) : null;
}

export function createEditorialGroundingInput(
  graph: ResearchClaimEvidenceGraph,
  requiredOriginalSources: readonly RequiredOriginalSourceReceipt[] = [],
): CreatorScriptBuildEditorialGroundingInput {
  const claims = new Map(graph.claims.filter(researchClaimRequiresEvidence).map(claim => [claim.claimId, claim]));
  const evidence = new Map(graph.evidence.map(item => [item.evidenceId, item]));
  const sources = new Map(graph.sources.map(source => [source.sourceId, source]));
  const receipts = new Map(requiredOriginalSources.map(receipt => [receipt.sourceId, receipt]));
  const pairs = graph.links.flatMap(({ claimId, evidenceId, stance }): GroundingPair[] => {
    const claim = claims.get(claimId);
    if (!claim || stance !== "supports") return [];
    const item = evidence.get(evidenceId)!;
    const source = sources.get(item.sourceId)!;
    const excerpt = item.excerpt ?? "";
    if (isOmissionMarkedHighlight(source, excerpt)) return [];
    const receipt = receipts.get(source.sourceId);
    const block = receipt?.blocks.find(({ start, end }) => source.summary?.slice(start, end) === excerpt);
    if (receipts.size && (!receipt || !block)) return [];
    return [{
      claimId, evidenceId, text: claim.text, claimType: claim.claimType,
      propositionKind: claim.propositionKind ?? null, origin: claim.origin ?? null,
      source: { id: source.sourceId, url: source.url, title: source.title,
        author: source.author, publisher: source.publisher },
      excerpt,
      ...(receipt && block ? { original: {
        documentSha256: receipt.documentSha256, start: block.rawStart, end: block.rawEnd,
        passageSha256: block.sha256, noteEvidenceIds: [],
      } } : {}),
    }];
  });
  const eligible = pairs.filter(pair => {
    const table = originalTable(pair);
    if (!table || !pair.original) return true;
    for (const note of table.notes ?? []) {
      const attached = pairs.find(other => other.claimId === pair.claimId && other.source.id === pair.source.id &&
        other.original?.documentSha256 === pair.original!.documentSha256 && other.original.start === note.start &&
        other.original.end === note.end && other.original.passageSha256 === note.sha256);
      if (!attached) return false;
      pair.original.noteEvidenceIds.push(attached.evidenceId);
    }
    return true;
  });
  return { policy: receipts.size ? MATERIAL_GROUNDING_POLICY : EDITORIAL_GROUNDING_POLICY, pairs: eligible };
}

type Review = { claimId: string; evidenceId: string; verdict: Verdict; quote: string | null; gap: string | null };

type MaterialPlan = { claims: Array<{ claimId: string; components: string[] }> };
type MaterialAssessment = { claims: Array<{
  claimId: string;
  scope: "complete" | "incomplete" | "uncertain";
  gap: string | null;
  components: Array<{ text: string; proof: Array<{ evidenceId: string; quote: string; cell: { row: number; column: number } | null }> }>;
}> };
type MaterialSupport = NonNullable<ResearchClaimEvidenceGraph["claims"][number]["materialSupport"]>;

function hasKeys(value: unknown, keys: string): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === keys;
}

export function validateEditorialMaterialPlan(input: CreatorScriptBuildEditorialGroundingInput, raw: unknown) {
  const plan = raw as MaterialPlan;
  const remaining = new Map(input.pairs.map(pair => [pair.claimId, pair.text]));
  if (!hasKeys(plan, "claims") || !Array.isArray(plan.claims) || plan.claims.length !== remaining.size) throw invalid();
  for (const claim of plan.claims) {
    if (!hasKeys(claim, "claimId,components") || !remaining.has(claim.claimId) || !Array.isArray(claim.components) ||
        !claim.components.length || claim.components.length > 12 ||
        claim.components.some(text => typeof text !== "string" || !compact(text)) ||
        compact(claim.components.join(" ")) !== compact(remaining.get(claim.claimId)!)) throw invalid();
    remaining.delete(claim.claimId);
  }
  return plan;
}

/** Each model-visible chunk retains its original separator and a verified UTF-16 end. */
export function editorialMaterialPartitionChunks(text: string) {
  return Array.from(text.matchAll(/\s*\S+\s*/gu),
    match => [match.index + match[0].length, match[0]] as const);
}

export function materializeEditorialMaterialPartition(input: CreatorScriptBuildEditorialGroundingInput, raw: unknown) {
  const partition = raw as { claims: Array<{ claimId: string; internalCuts: number[] }> };
  const remaining = new Map(input.pairs.map(pair => [pair.claimId, pair.text]));
  if (!hasKeys(partition, "claims") || !Array.isArray(partition.claims) || partition.claims.length !== remaining.size) throw invalid();
  const claims = partition.claims.map(claim => {
    if (!hasKeys(claim, "claimId,internalCuts") || !Array.isArray(claim.internalCuts) ||
        claim.internalCuts.length > 11) throw invalid();
    const text = remaining.get(claim.claimId);
    if (text === undefined) throw invalid();
    remaining.delete(claim.claimId);
    const permitted = new Set(editorialMaterialPartitionChunks(text).slice(0, -1).map(([end]) => end));
    let start = 0;
    const components = claim.internalCuts.map(cut => {
      if (!Number.isSafeInteger(cut) || cut <= start || !permitted.has(cut)) throw invalid();
      const component = text.slice(start, cut);
      start = cut;
      return component;
    });
    components.push(text.slice(start));
    if (components.join("") !== text) throw invalid();
    return { claimId: claim.claimId, components };
  });
  return validateEditorialMaterialPlan(input, { claims });
}

/** A table component cannot mix explicitly named scopes that the evidence selector checks separately. */
export function mixesEditorialTableGroups(component: string) {
  const groups = new Set(Array.from(component.matchAll(/\bgroup\s+(\d+)\b/giu), match => match[1]));
  return groups.size > 1 || (groups.size > 0 && /\bnon[- ]article\b/iu.test(component));
}

/** Find a table-backed component that cannot be bound to one named group. */
export function findCrossGroupEditorialComponent(input: CreatorScriptBuildEditorialGroundingInput, plan: MaterialPlan) {
  const tableClaims = new Set(input.pairs.filter(pair => originalTable(pair)).map(pair => pair.claimId));
  for (const claim of plan.claims) {
    if (!tableClaims.has(claim.claimId)) continue;
    for (const [componentIndex, component] of claim.components.entries()) {
      if (mixesEditorialTableGroups(component)) {
        return { claimId: claim.claimId, componentIndex };
      }
    }
  }
  return null;
}

/** A literal-anchor check can veto an assessment; it cannot establish semantic support. */
function proofAnchors(text: string) {
  const normalized = text.normalize("NFKC").toLowerCase()
    .replace(/\b(?:gt\s*co2|gigatonnes?\s+(?:of\s+)?(?:co2|carbon dioxide))[\s\-‐‑–]+(?:eq|equivalent)\b/gu, "gtco2eq")
    .replace(/\bper cent\b/gu, "%")
    .replace(/\b(?:gigatonnes?|gt)\b/gu, "gt")
    .replace(/\b(?:gigagrams?|gg)\b/gu, "gg")
    .replace(/\b(?:years?|yr)\b/gu, "year")
    .replace(/\bper\s+(year|decade|month|day|hour)\b|\b(year|decade|month|day|hour)\s*[−-]\s*1\b/gu,
      (_, per, inverse) => "/" + (per ?? inverse))
    .replace(/\bgtco2eq(?:\s+emissions?)?\s+(?=\/)/gu, "gtco2eq");
  return new Set(normalized.match(/\bgtco2eq(?:\/(?:year|decade|month|day|hour))?\b|\d+(?:[.,]\d+)?|%|°\s*c|\b(?:gg|gt|co2)\b|\/(?:year|decade|month|day|hour)\b/gu)
    ?.map(value => value.replace(/\s+/gu, "").replace(",", ".")) ?? []);
}

const CONTROL_FREE = /\b(?:no|without|absent|absence of)\b[^.!?]{0,55}\b(?:controls?|interventions?|treatment|measures?)\b/iu;
const COMPLIANCE_CONDITION = /\b(?:assum\w*|subject to|under|if|with)\b[^.!?]{0,65}\b(?:compl(?:iance|y|ies)|adherence)\b/iu;

// A nominal premise can be the subject of a modal consequence, as in
// "full compliance with the agreement would reduce emissions".
const MODAL_COMPLIANCE_PREMISE = /\b((?:[\p{L}\p{N}-]+\s+){0,8}(?:compliance|adherence))(?:\s+(?:with|to)\s+[^,;.!?]{1,70}?)?\s*,?\s+(?:would|could)\s+(?!not\b|never\b)\p{L}+/iu;
// An explicit scenario premise may coordinate a compliance assumption with
// other controls. Keep the same scope checks as for a modal premise.
const COMBINED_COMPLIANCE_PREMISE = /\bscenarios?\s+combining\s+((?:(?:global|worldwide|full|complete|partial|limited|incomplete)\s+){0,2}(?:compliance|adherence))\s+(?:with|to)\b/iu;
const COMPLIANCE_SCOPE = [
  /\b(?:global|worldwide)\b/iu,
  /\b(?:full|complete)\b/iu,
  /\b(?:partial|limited|incomplete|non[- ]?compliance|lack|failure|no|without|not)\b/iu,
];
const COMPLIANCE_MENTION = /\b(?:compliance|adherence|complied|adhered)\b/iu;
const OBSERVED_COMPLIANCE = [
  /\b(?:compliance|adherence)(?:\s+(?:with|to)\s+[^,;.!?]{1,70}?)?\s+(?:(?:has|have|had)\s+(?:already\s+)?)?(?:been\s+|was\s+|were\s+|is\s+)?(?:achieved|attained|observed|confirmed|verified|occurred)\b/giu,
  /\b(?:has|have|had)\s+(?:already\s+)?(?:fully\s+)?(?:complied|adhered)\b/giu,
  /\b(?:is|are|was|were)\s+(?:already\s+|now\s+)?in\s+(?:full\s+)?compliance\b/giu,
  /\b(?:achieved|attained|observed|confirmed|verified)\s+(?:[\p{L}-]+\s+){0,5}(?:compliance|adherence)\b/giu,
];
const HYPOTHETICAL_PREFIX = /\b(?:if|assuming|assume|whether)\b[^,;.!?]*$|\b(?:in|under) (?:an? |the )?hypothetical scenario\s*,?[^;.!?]*$/iu;

function describesObservedCompliance(text: string) {
  return OBSERVED_COMPLIANCE.some(pattern => Array.from(text.matchAll(pattern)).some(match =>
    !HYPOTHETICAL_PREFIX.test(text.slice(0, match.index))));
}

function hasGroundedCompliancePremise(claim: string, quote: string, sourceCondition: string, excerpt: string) {
  const premise = (claim.match(COMBINED_COMPLIANCE_PREMISE) ?? claim.match(MODAL_COMPLIANCE_PREMISE))?.[1];
  const quotedCondition = quote.match(COMPLIANCE_CONDITION)?.[0];
  return premise !== undefined && quotedCondition !== undefined &&
    COMPLIANCE_SCOPE.every(scope => scope.test(premise) === scope.test(sourceCondition) &&
      scope.test(premise) === scope.test(quotedCondition)) &&
    (!CONTROL_FREE.test(excerpt) || CONTROL_FREE.test(claim));
}

const CAUSATION = /\b(?:caus(?:e[sd]?|ing)|led to|leads to|result(?:s|ed) in|because|due to)\b/iu;
const OBLIGATION = /\b(?:requir(?:e[sd]?|ing)|oblig(?:es?|ed|ations?)|shall|must|mandatory|legally binding)\b/iu;
const ADVERSE_COMPLIANCE_FINDING = /\b(?:non[- ]?compliance|non[- ]?compliant|not compliant|violation[s]?|violat(?:es|ed|ing)|breach(?:es|ed)?|(?:fail(?:ed|s)?|failure) to comply|(?:incomplete|insufficient) (?:[\p{L}\p{N}-]+ ){0,3}compliance)\b/iu;

function lacksExplicitRelation(component: string, proof: string) {
  return [CONTROL_FREE, CAUSATION, OBLIGATION].some(pattern => pattern.test(component) && !pattern.test(proof));
}

type MaterialProof = MaterialAssessment["claims"][number]["components"][number]["proof"][number];

function tableSelection(table: OriginalTable, cell: MaterialProof["cell"]) {
  if (!cell || !hasKeys(cell, "column,row") || !Number.isSafeInteger(cell.row) ||
      !Number.isSafeInteger(cell.column) || cell.row < 0 || cell.column < 0) throw invalid();
  let start = 0;
  for (const [header, width] of table.columns) {
    if (cell.column < start + width) {
      const adjacent = table.rows[cell.row]?.slice(start, start + width);
      const cellValue = table.rows[cell.row]?.[cell.column];
      if (!adjacent || !cellValue) throw invalid();
      return { header, adjacent, cellValue, firstColumn: start, row: cell.row };
    }
    start += width;
  }
  throw invalid();
}


const TABLE_ENTRY_PREFIX = "The table entry for ";

export function readEditorialTableUnit(table: OriginalTable, row: number, firstColumn: number) {
  if (!table.rows[row]?.[firstColumn]?.trim()) return null;
  const { header, adjacent, firstColumn: groupStart } = tableSelection(table, { row, column: firstColumn });
  if (groupStart !== firstColumn || adjacent.some(cell => !cell.trim() || /^[-–—]+$/u.test(cell))) return null;
  const applicableNoteIndexes = (table.notes ?? []).flatMap((note, index) => note.cells.some(([noteRow, column]) =>
    (noteRow === -1 || noteRow === row) && column >= firstColumn && column < firstColumn + adjacent.length) ? [index] : []);
  const cells = adjacent.map(cell => `“${cell}”`).join(" and ");
  const qualification = applicableNoteIndexes.length ? ", subject to the marked table note" : "";
  return { header, cells: adjacent, applicableNoteIndexes,
    text: `${TABLE_ENTRY_PREFIX}“${header}” lists ${cells}${qualification}.` };
}

function checkTableQuote(pair: GroundingPair, proof: MaterialProof, component: string) {
  const table = originalTable(pair);
  if (!table) {
    if (proof.cell !== null) throw invalid();
    return "";
  }
  const { header, adjacent, cellValue, firstColumn, row } = tableSelection(table, proof.cell);
  if (pair.text.startsWith(TABLE_ENTRY_PREFIX) && readEditorialTableUnit(table, row, firstColumn)?.text !== pair.text) throw invalid();
  if (![...adjacent, JSON.stringify(adjacent).slice(1, -1)].some(value =>
      compact(value).includes(compact(proof.quote))) ||
      (!compact(proof.quote).includes(compact(cellValue)) &&
        !compact(cellValue).includes(compact(proof.quote)))) throw invalid();
  const expectedGroup = component.match(/\bgroup\s+(\d+)\b/iu)?.[1];
  const actualGroup = header.match(/\bgroup\s+(\d+)\b/iu)?.[1];
  if (expectedGroup && expectedGroup !== actualGroup) throw invalid();
  if (/\bnon[- ]article\b/iu.test(component) && !/\bnon[- ]article\b/iu.test(header)) throw invalid();
  return header;
}

const coverageSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });

type MaterialSelection = Omit<MaterialProof, "quote"> & { range: { first: number; last: number } | null };
type MaterialSelectionAssessment = { claims: Array<Omit<MaterialAssessment["claims"][number], "components"> & {
  components: Array<{ text: string; proof: MaterialSelection[] }>;
}> };

/** Project the model's references back onto the admitted passage before ordinary grounding validation. */
export function createEditorialMaterialCoverage(input: CreatorScriptBuildEditorialGroundingInput) {
  const pairs = new Map(input.pairs.map(pair => {
    const table = originalTable(pair);
    const spans = table ? [] : Array.from(coverageSegmenter.segment(pair.excerpt));
    return [pairKey(pair.claimId, pair.evidenceId), { pair, table, spans }] as const;
  }));

  function materialize(raw: unknown): MaterialAssessment {
    const assessment = raw as MaterialSelectionAssessment;
    if (!hasKeys(assessment, "claims") || !Array.isArray(assessment.claims)) throw invalid();
    return { claims: assessment.claims.map(claim => {
      if (!hasKeys(claim, "claimId,components,gap,scope") || !Array.isArray(claim.components)) throw invalid();
      return { ...claim, components: claim.components.map(component => {
        if (!hasKeys(component, "proof,text") || !Array.isArray(component.proof) || component.proof.length > 8) throw invalid();
        return { ...component, proof: component.proof.map(selection => {
          if (!hasKeys(selection, "cell,evidenceId,range")) throw invalid();
          const { evidenceId, range, cell } = selection;
          const entry = pairs.get(pairKey(claim.claimId, evidenceId));
          if (!entry) throw invalid();
          const { pair, table, spans } = entry;
          let quote: string;
          if (table) {
            if (range !== null) throw invalid();
            const { adjacent } = tableSelection(table, cell);
            quote = JSON.stringify(adjacent).slice(1, -1);
          } else {
            if (cell !== null || !range || !hasKeys(range, "first,last") ||
                !Number.isSafeInteger(range.first) || !Number.isSafeInteger(range.last) ||
                range.first < 0 || range.first > range.last || range.last >= spans.length) throw invalid();
            const first = spans[range.first];
            const last = spans[range.last];
            quote = pair.excerpt.slice(first.index, last.index + last.segment.length);
          }
          if (!pair.excerpt.includes(quote)) throw invalid();
          return { evidenceId, quote, cell };
        }) };
      }) };
    }) };
  }
  return {
    pairs: [...pairs.values()].map(({ pair: { excerpt, ...pair }, table, spans }) =>
      table ? { ...pair, excerpt } : { ...pair, quoteSpans: spans.map(({ segment }) => segment) }),
    materialize,
  };
}

/** Quarantine a malformed claim result without granting it any evidence authority.
 * The envelope must still enumerate every admitted claim exactly once. */
export function materializeIsolatedEditorialCoverage(
  input: CreatorScriptBuildEditorialGroundingInput, plan: MaterialPlan, raw: unknown,
): { plan: MaterialPlan; assessment: MaterialAssessment } {
  if (input.policy !== MATERIAL_GROUNDING_POLICY) throw invalid();
  validateEditorialMaterialPlan(input, plan);
  const assessment = raw as MaterialSelectionAssessment;
  if (!hasKeys(assessment, "claims") || !Array.isArray(assessment.claims) ||
      assessment.claims.length !== plan.claims.length) throw invalid();
  const byId = new Map<string, MaterialSelectionAssessment["claims"][number]>();
  const admitted = new Set(plan.claims.map(claim => claim.claimId));
  for (const claim of assessment.claims) {
    if (!claim || !admitted.has(claim.claimId) || byId.has(claim.claimId)) throw invalid();
    byId.set(claim.claimId, claim);
  }
  return { plan, assessment: { claims: plan.claims.map(claim => {
    const one = { ...input, pairs: input.pairs.filter(pair => pair.claimId === claim.claimId) };
    const onePlan = { claims: [claim] };
    try {
      if (claim.components.some((component, i) => /\bgroup\s*$/iu.test(component) &&
          /^\s*\d+\b/u.test(claim.components[i + 1] ?? ""))) throw invalid();
      const selected = createEditorialMaterialCoverage(one).materialize({ claims: [byId.get(claim.claimId)] });
      validateMaterialGrounding(one, { plan: onePlan, assessment: selected });
      return selected.claims[0];
    } catch (error) {
      // Do not reinterpret unexpected infrastructure or source parsing errors as model defects.
      if (!(error instanceof Error) || error.message !== invalid().message) throw error;
      return { claimId: claim.claimId, scope: "uncertain" as const,
        gap: "Claim-local proof reference or component boundary failed validation; fresh assessment required.",
        components: claim.components.map(text => ({ text, proof: [] })) };
    }
  }) } };
}

/** The replacement may cover only unsupported claims, and never replace accepted proof. */
export function mergeIsolatedEditorialGrounding(
  input: CreatorScriptBuildEditorialGroundingInput, initial: unknown, replacement: unknown,
) {
  if (input.policy !== MATERIAL_GROUNDING_POLICY) throw invalid();
  const first = initial as { plan: MaterialPlan; assessment: MaterialAssessment };
  const initialReview = validateMaterialGrounding(input, first);
  const missing = new Set(first.plan.claims.map(claim => claim.claimId)
    .filter(id => !initialReview.materialSupport.has(id)));
  if (!missing.size) throw invalid();
  const subset = { ...input, pairs: input.pairs.filter(pair => missing.has(pair.claimId)) };
  const next = replacement as { plan: MaterialPlan; assessment: MaterialAssessment };
  validateMaterialGrounding(subset, next);
  const plans = new Map(next.plan.claims.map(claim => [claim.claimId, claim]));
  const assessments = new Map(next.assessment.claims.map(claim => [claim.claimId, claim]));
  const merged = {
    plan: { claims: first.plan.claims.map(claim => missing.has(claim.claimId) ? plans.get(claim.claimId)! : claim) },
    assessment: { claims: first.assessment.claims.map(claim => missing.has(claim.claimId) ? assessments.get(claim.claimId)! : claim) },
  };
  validateMaterialGrounding(input, merged);
  return merged;
}

/** Versioned, claim-local recovery. No model-generated component cuts, prose ranges,
 * table coordinates, quotations, or new claim/evidence identities are accepted. */
export const FIXED_EDITORIAL_RECOVERY_POLICY = "claim-local-grounding-recovery-v2" as const;
export type FixedEditorialRecoveryContext = Readonly<{
  policy: typeof FIXED_EDITORIAL_RECOVERY_POLICY;
  priorGaps: readonly { claimId: string; gaps: readonly string[] }[];
}>;

type FixedRecoveryOption = { optionId: string; proof: MaterialProof; requiredNoteIds: readonly string[];
  source: GroundingPair["source"]; original: NonNullable<GroundingPair["original"]>; header: string | null };
type FixedRecoveryClaim = { key: string; claimId: string; text: string; claimType: string;
  propositionKind: string | null; origin: GroundingPair["origin"]; priorGaps: readonly string[]; options: FixedRecoveryOption[] };

export function createFixedEditorialRecovery(input: CreatorScriptBuildEditorialGroundingInput, context: FixedEditorialRecoveryContext) {
  if (input.policy !== MATERIAL_GROUNDING_POLICY || context.policy !== FIXED_EDITORIAL_RECOVERY_POLICY ||
      !input.pairs.length || input.pairs.length > 60 || !Array.isArray(context.priorGaps)) throw invalid();
  const grouped = new Map<string, GroundingPair[]>();
  const seenPairs = new Set<string>();
  for (const pair of input.pairs) {
    const key = pairKey(pair.claimId, pair.evidenceId);
    if (!pair.original || !pair.excerpt.trim() || seenPairs.has(key)) throw invalid();
    seenPairs.add(key);
    const group = grouped.get(pair.claimId) ?? [];
    if (group.length && (pair.text !== group[0].text || pair.claimType !== group[0].claimType ||
        pair.propositionKind !== group[0].propositionKind || JSON.stringify(pair.origin) !== JSON.stringify(group[0].origin))) throw invalid();
    group.push(pair); grouped.set(pair.claimId, group);
  }
  const gapsById = new Map<string, readonly string[]>();
  for (const item of context.priorGaps) {
    if (!grouped.has(item.claimId) || gapsById.has(item.claimId) || !Array.isArray(item.gaps) ||
        item.gaps.length > 60 || item.gaps.some((g: unknown) => typeof g !== "string" || !compact(g) || g.length > 500)) throw invalid();
    gapsById.set(item.claimId, item.gaps);
  }
  if (gapsById.size !== grouped.size) throw invalid();
  const claims: FixedRecoveryClaim[] = [];
  for (const [claimId, pairs] of grouped) {
    const first = pairs[0], key = `c${claims.length + 1}`;
    const options: FixedRecoveryOption[] = [];
    const add = (pair: GroundingPair, quote: string, cell: MaterialProof["cell"], header: string | null) => {
      if (compact(quote).length < 12) return;
      options.push({ optionId: `${key}e${options.length + 1}`, proof: { evidenceId: pair.evidenceId, quote, cell },
        requiredNoteIds: pair.original!.noteEvidenceIds, source: pair.source, original: pair.original!, header });
    };
    for (const pair of pairs) {
      const table = originalTable(pair);
      if (!table) { add(pair, pair.excerpt, null, null); continue; }
      // A table row is only an option for its exact canonical claim. Never supply
      // unrelated rows or let a model assemble values across group boundaries.
      for (const [rowIndex] of table.rows.entries()) {
        let col = 0;
        for (const [, width] of table.columns) {
          const unit = readEditorialTableUnit(table, rowIndex, col);
          if (unit && unit.text === first.text) {
            add(pair, JSON.stringify(unit.cells).slice(1, -1), { row: rowIndex, column: col }, unit.header);
          }
          col += width;
        }
      }
    }
    claims.push({ key, claimId, text: first.text, claimType: first.claimType, propositionKind: first.propositionKind,
      origin: first.origin, priorGaps: gapsById.get(claimId)!, options });
  }
  const plan: MaterialPlan = { claims: claims.map(c => ({ claimId: c.claimId, components: [c.text] })) };
  validateEditorialMaterialPlan(input, plan);
  // Expose source identity and exact, complete admitted prose passages. For tables,
  // expose only the verified row plus its bound notes as separate options.
  const user = { policy: FIXED_EDITORIAL_RECOVERY_POLICY, claims: claims.map(c => ({ key: c.key, claimId: c.claimId,
    text: c.text, claimType: c.claimType, propositionKind: c.propositionKind, origin: c.origin, priorGaps: c.priorGaps,
    options: c.options.map(o => ({ optionId: o.optionId, evidenceId: o.proof.evidenceId, source: o.source,
      original: o.original, quotation: o.proof.quote, header: o.header, requiredNoteIds: o.requiredNoteIds })) })) };
  // Per-claim properties and enums make a foreign option unrepresentable in the
  // ordinary structured response. Runtime validation remains authoritative.
  const schema: Record<string, unknown> = { type: "object", additionalProperties: false,
    required: claims.map(c => c.key), properties: Object.fromEntries(claims.map(c => [c.key, {
      type: "object", additionalProperties: false, required: ["scope", "gap", "optionIds"], properties: {
        scope: { type: "string", enum: ["complete", "incomplete", "uncertain"] }, gap: { type: ["string", "null"] },
        optionIds: { type: "array", maxItems: Math.min(8, c.options.length), items: c.options.length
          ? { type: "string", enum: c.options.map(o => o.optionId) } : { type: "string" } },
      },
    }])) };
  function materialize(raw: unknown): { plan: MaterialPlan; assessment: MaterialAssessment } {
    if (!hasKeys(raw, claims.map(c => c.key).sort().join(","))) throw invalid();
    const values = raw as Record<string, {scope: MaterialAssessment["claims"][number]["scope"]; gap: string | null; optionIds: string[]}>;
    const assessment: MaterialAssessment = { claims: claims.map(c => {
      const block = (gap: string): MaterialAssessment["claims"][number] => ({ claimId: c.claimId, scope: "uncertain", gap,
        components: [{ text: c.text, proof: [] }] });
      const result = values[c.key];
      if (!hasKeys(result, "gap,optionIds,scope") || !["complete", "incomplete", "uncertain"].includes(result.scope) ||
          !Array.isArray(result.optionIds) || result.optionIds.length > 8 || new Set(result.optionIds).size !== result.optionIds.length ||
          result.optionIds.some(id => typeof id !== "string" || !c.options.some(o => o.optionId === id)) ||
          (result.scope === "complete" ? result.gap !== null || !result.optionIds.length :
            typeof result.gap !== "string" || !compact(result.gap) || result.gap.length > 500 || result.optionIds.length !== 0))
        return block("Fixed recovery response violates the claim-local decision contract.");
      if (result.scope !== "complete") return { claimId: c.claimId, scope: result.scope, gap: result.gap,
        components: [{ text: c.text, proof: [] }] };
      const selected = result.optionIds.map(id => c.options.find(o => o.optionId === id)!);
      const evidenceIds = new Set(selected.map(o => o.proof.evidenceId));
      if (evidenceIds.size !== selected.length || selected.some(o => o.requiredNoteIds.some(id => !evidenceIds.has(id))))
        return block("Fixed recovery proof omits a bound note or duplicates a source passage.");
      const one = { ...input, pairs: grouped.get(c.claimId)! };
      const onePlan = { claims: [{ claimId: c.claimId, components: [c.text] }] };
      const value: MaterialAssessment["claims"][number] = { claimId: c.claimId, scope: "complete", gap: null,
        components: [{ text: c.text, proof: selected.map(o => o.proof) }] };
      try {
        if (findCrossGroupEditorialComponent(one, onePlan)) return block("Fixed recovery cannot combine distinct table groups.");
        const checked = validateMaterialGrounding(one, { plan: onePlan, assessment: { claims: [value] } });
        if (!checked.materialSupport.has(c.claimId)) return block(checked.reviews.find(r => r.gap)?.gap ?? "Existing material grounding veto.");
        return value;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== invalid().message) throw error;
        return block("Existing material grounding contract rejected the fixed recovery proof.");
      }
    }) };
    validateMaterialGrounding(input, { plan, assessment });
    return { plan, assessment };
  }
  return { user, schema, materialize };
}

function validateMaterialGrounding(input: CreatorScriptBuildEditorialGroundingInput, raw: unknown): {
  reviews: Review[];
  materialSupport: Map<string, MaterialSupport>;
} {
  const response = raw as { plan: MaterialPlan; assessment: MaterialAssessment };
  if (!hasKeys(response, "assessment,plan")) throw invalid();
  const plan = validateEditorialMaterialPlan(input, response.plan);
  const planned = new Map(plan.claims.map(claim => [claim.claimId, claim.components]));
  const pairs = new Map(input.pairs.map(pair => [pairKey(pair.claimId, pair.evidenceId), pair]));
  const materialSupport = new Map<string, MaterialSupport>();
  const gaps = new Map<string, string>();
  const assessment = response.assessment;
  if (!hasKeys(assessment, "claims") || !Array.isArray(assessment.claims) || assessment.claims.length !== planned.size) throw invalid();
  for (const claim of assessment.claims) {
    const expected = planned.get(claim?.claimId);
    if (!expected || !hasKeys(claim, "claimId,components,gap,scope") ||
        !["complete", "incomplete", "uncertain"].includes(claim.scope) ||
        (claim.scope === "complete" ? claim.gap !== null : typeof claim.gap !== "string" || !compact(claim.gap) || claim.gap.length > 500) ||
        !Array.isArray(claim.components) || claim.components.length !== expected.length) throw invalid();
    planned.delete(claim.claimId);
    const components: MaterialSupport = [];
    let quotesComplianceFinding = false;
    let quotesObservedCompliance = false;
    const quotedCompliancePremises = new Map<string, boolean>();
    for (const [index, component] of claim.components.entries()) {
      if (!hasKeys(component, "proof,text") || component.text !== expected[index] ||
          !Array.isArray(component.proof) || component.proof.length > 8) throw invalid();
      const evidenceIds = new Set<string>();
      const proofIds = new Set<string>();
      const quotedAnchors = new Set<string>();
      const quotations: string[] = [];
      const evidenceDate = component.text.match(/\b(\d{4}) (?:assessment|report|study)\b/iu)?.[1];
      for (const proof of component.proof) {
        if (!hasKeys(proof, "cell,evidenceId,quote") || typeof proof.evidenceId !== "string" ||
            typeof proof.quote !== "string" || compact(proof.quote).length < 12 || proofIds.has(proof.evidenceId)) throw invalid();
        proofIds.add(proof.evidenceId);
        const pair = pairs.get(pairKey(claim.claimId, proof.evidenceId));
        if (!pair || !compact(pair.excerpt).includes(compact(proof.quote))) throw invalid();
        evidenceIds.add(proof.evidenceId);
        for (const note of pair.original?.noteEvidenceIds ?? []) evidenceIds.add(note);
        const header = checkTableQuote(pair, proof, component.text);
        quotations.push(proof.quote);
        quotesComplianceFinding ||= ADVERSE_COMPLIANCE_FINDING.test(proof.quote);
        quotesObservedCompliance ||= describesObservedCompliance(proof.quote);
        if (evidenceDate && pair.origin?.referencedWork === pair.source.url &&
            proofAnchors(pair.source.title).has(evidenceDate)) quotedAnchors.add(evidenceDate);
        for (const token of proofAnchors(proof.quote + " " + header)) quotedAnchors.add(token);
        const reportYear = /\b(?:assessment|report)\b/iu.test(pair.source.title)
          ? pair.source.title.match(/\b(?:19|20)\d{2}\b/u)?.[0] : undefined;
        if (reportYear && /\b(?:not identified|not been identified|not yet identified)\b/iu.test(pair.excerpt) &&
            /\b(?:not identified|not been identified|not yet identified|unidentified)\b/iu.test(pair.text) &&
            !proofAnchors(pair.text).has(reportYear)) {
          gaps.set(claim.claimId, "A dated source's unresolved observation must remain bound to its reporting period.");
        }
        const sourceCondition = pair.excerpt.match(COMPLIANCE_CONDITION)?.[0];
        if (sourceCondition && (/\b(?:project\w*|estimat\w*)\b/iu.test(pair.text) || COMPLIANCE_MENTION.test(pair.text)) &&
            !COMPLIANCE_CONDITION.test(pair.text)) {
          quotedCompliancePremises.set(pair.evidenceId, quotedCompliancePremises.get(pair.evidenceId) === true ||
            hasGroundedCompliancePremise(pair.text, proof.quote, sourceCondition, pair.excerpt));
        }
      }
      if (!evidenceIds.size || lacksExplicitRelation(component.text, quotations.join(" ")) ||
          [...proofAnchors(component.text)].some(token => !quotedAnchors.has(token))) {
        gaps.set(claim.claimId, "A material component lacks an exact source quotation or a matching quantitative anchor.");
      }
      components.push({ text: component.text, evidenceIds: [...evidenceIds] });
    }
    // A requirement or an observed discrepancy alone cannot support a finding
    // of noncompliance. Check the whole claim so partitioning cannot hide it.
    const completeText = input.pairs.find(pair => pair.claimId === claim.claimId)!.text;
    if (ADVERSE_COMPLIANCE_FINDING.test(completeText) && !quotesComplianceFinding) {
      gaps.set(claim.claimId, "A compliance finding requires an explicit finding in a selected quotation.");
    }
    if (Array.from(quotedCompliancePremises.values()).some(premiseQuoted => !premiseQuoted)) {
      gaps.set(claim.claimId, "The claim omits an explicit original-source compliance condition.");
    }
    if (describesObservedCompliance(completeText) && !quotesObservedCompliance) {
      gaps.set(claim.claimId, "An assertion of achieved compliance requires an explicit finding in a selected quotation.");
    }
    if (claim.scope !== "complete") gaps.set(claim.claimId, claim.gap!);
    if (!gaps.has(claim.claimId)) materialSupport.set(claim.claimId, components);
  }
  return {
    materialSupport,
    reviews: input.pairs.map(pair => {
      const proven = materialSupport.get(pair.claimId)?.some(component => component.evidenceIds.includes(pair.evidenceId));
      return { claimId: pair.claimId, evidenceId: pair.evidenceId, verdict: proven ? "full" : "partial",
        quote: proven ? pair.excerpt : null, gap: proven ? null : gaps.get(pair.claimId) ?? "Excluded from the verified material support." };
    }),
  };
}

export function validateEditorialGrounding(
  input: CreatorScriptBuildEditorialGroundingInput,
  response: unknown,
): { reviews: Review[]; materialSupport?: Map<string, MaterialSupport> } {
  if (input.policy === MATERIAL_GROUNDING_POLICY) return validateMaterialGrounding(input, response);
  const value = response as { reviews?: unknown } | null;
  if (!value || Object.keys(value).join(",") !== "reviews" ||
      !Array.isArray(value.reviews) || value.reviews.length !== input.pairs.length) throw invalid();

  const remaining = new Map(input.pairs.map(pair => [pairKey(pair.claimId, pair.evidenceId), pair]));
  const reviews = value.reviews.map((review: Review) => {
    if (!review || Object.keys(review).sort().join(",") !== "claimId,evidenceId,gap,quote,verdict" ||
        typeof review.claimId !== "string" || typeof review.evidenceId !== "string" ||
        !EDITORIAL_GROUNDING_VERDICTS.includes(review.verdict)) throw invalid();
    const key = pairKey(review.claimId, review.evidenceId);
    const pair = remaining.get(key);
    if (!pair) throw invalid();
    remaining.delete(key);
    if (review.verdict === "full") {
      if (typeof review.quote !== "string" || compact(review.quote).length < 12 ||
          !compact(pair.excerpt).includes(compact(review.quote)) || review.gap !== null) throw invalid();
    } else if (review.quote !== null || typeof review.gap !== "string" ||
        !compact(review.gap) || review.gap.length > 500) {
      throw invalid();
    }
    return review;
  });
  return { reviews };
}

/** A semantic verdict can prune support, never add authority to a source or change a claim. */
export function projectEditorialGrounding(input: {
  graph: ResearchClaimEvidenceGraph;
  sourceAssessments: readonly ResearchSourceAssessment[];
  review: ReturnType<typeof validateEditorialGrounding>;
}) {
  const required = new Set(input.graph.claims.filter(researchClaimRequiresEvidence).map(claim => claim.claimId));
  const fullPairs = new Set(input.review.reviews.filter(review => review.verdict === "full")
    .map(review => pairKey(review.claimId, review.evidenceId)));
  const links = input.graph.links.filter(link => link.stance !== "supports" || !required.has(link.claimId) ||
    fullPairs.has(pairKey(link.claimId, link.evidenceId)));
  const retained = new Set(links.map(link => link.evidenceId));
  const graph = createResearchClaimEvidenceGraph({
    ...input.graph,
    claims: input.graph.claims.map(claim => {
      const materialSupport = input.review.materialSupport?.get(claim.claimId);
      return materialSupport ? { ...claim, materialSupport } : claim;
    }),
    links, evidence: input.graph.evidence.filter(item => retained.has(item.evidenceId)),
  });
  const authority = resolveClaimAuthority({graph, sourceAssessments: [...input.sourceAssessments]});
  const blocked = authority.claims.filter(claim => required.has(claim.claimId) &&
    claim.status !== "SUPPORTED" && claim.status !== "SUPPORTED_PRIMARY").map(claim => {
    const votes = input.review.reviews.filter(review => review.claimId === claim.claimId);
    const status = claim.status === "PRIMARY_REQUIRED_MISSING" || votes.some(review => review.verdict === "needs_review")
      ? "needs_review" : votes.some(review => review.verdict === "partial") ? "partial" : "unsupported";
    return { claimId: claim.claimId, status };
  });
  return { graph, blocked };
}
