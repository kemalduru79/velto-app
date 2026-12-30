// Historical deterministic quality rules; activation is version-bound by the snapshot.
// Source: historical branch 7e942a4e; no retry runner or paid executor imported.
import {countCreatorScriptWords, type CreatorScriptSectionBudget} from "./creatorScript.ts";
import type {ScriptPlannerEditorialContext} from "../research/scriptPlannerEditorialContext.ts";
function cleanApprovedTheme(value: unknown) {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(/^[\s"'“”‘’\-–—:]+|[\s"'“”‘’\-–—:.]+$/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 80);
  if (!cleaned || cleaned.split(/\s+/u).length > 8) return "";
  return cleaned;
}

function splitApprovedThemeList(value: string) {
  const normalized = value
    .replace(/\s*[,;]\s*(?:and|&)\s+/giu, ",")
    .replace(/[.!?]+$/gu, "");
  return [...new Set(
    normalized
      .split(/[,;|]/u)
      .map((item) => cleanApprovedTheme(item))
      .filter(Boolean),
  )];
}

function findStructuredApprovedThemes(value: unknown): string[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  for (const [key, item] of entries) {
    if (!/^(?:themes|mainThemes|contentThemes|thematicProgression)$/iu.test(key) ||
        !Array.isArray(item)) continue;
    const themes = item.map((theme) => cleanApprovedTheme(theme)).filter(Boolean);
    if (themes.length >= 2 && themes.length <= 10 && themes.length === item.length) {
      return [...new Set(themes)];
    }
  }
  for (const [, item] of entries) {
    const nested = findStructuredApprovedThemes(item);
    if (nested) return nested;
  }
  return null;
}

function findFocusedApprovedThemes(value: unknown): string[] | null {
  if (typeof value === "string") {
    const lowerValue = value.toLocaleLowerCase();
    const markers = ["focusing on ", "focus on "];
    for (const marker of markers) {
      const markerIndex = lowerValue.indexOf(marker);
      if (markerIndex < 0) continue;
      const clause = value
        .slice(markerIndex + marker.length)
        .split(/[.!?]/u)[0]
        ?.trim() || "";
      const themes = splitApprovedThemeList(clause);
      if (themes.length >= 2 && themes.length <= 10) return themes;
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = findFocusedApprovedThemes(item);
      if (nested) return nested;
    }
    return null;
  }
  if (!value || typeof value !== "object") return null;
  for (const item of Object.values(value as Record<string, unknown>)) {
    const nested = findFocusedApprovedThemes(item);
    if (nested) return nested;
  }
  return null;
}

function findProductionPlanApprovedThemes(value: unknown): string[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  for (const [key, item] of entries) {
    if (!/^productionPlan$/iu.test(key) || !Array.isArray(item)) continue;
    for (const instruction of item) {
      if (typeof instruction !== "string") continue;
      const lowerInstruction = instruction.toLocaleLowerCase();
      const markers = ["main themes:", "themes:", "thematic sections:", "thematic section:"];
      const marker = markers.find((item) => lowerInstruction.includes(item));
      if (!marker) continue;
      const markerIndex = lowerInstruction.indexOf(marker);
      let themeClause = instruction.slice(markerIndex + marker.length).trim();
      const transitionSuffixIndex = themeClause.toLocaleLowerCase().indexOf(", with ");
      if (transitionSuffixIndex >= 0) {
        themeClause = themeClause.slice(0, transitionSuffixIndex).trim();
      }
      const themes = splitApprovedThemeList(themeClause);
      if (themes.length >= 2 && themes.length <= 10) return themes;
    }
  }
  for (const [, item] of entries) {
    const nested = findProductionPlanApprovedThemes(item);
    if (nested) return nested;
  }
  return null;
}

export function extractCreatorScriptApprovedThemeSequence(
  approvedStrategy: unknown,
) {
  return findStructuredApprovedThemes(approvedStrategy) ||
    findProductionPlanApprovedThemes(approvedStrategy) ||
    findFocusedApprovedThemes(approvedStrategy) ||
    [];
}

function approvedThemeToken(theme: string) {
  const token = theme
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 60);
  return token || "theme";
}

export function adaptCreatorScriptSectionPlanToApprovedThemes(input: {
  plan: CreatorScriptSectionBudget[];
  approvedStrategy: unknown;
}) {
  const bodySections = input.plan.filter((section) => section.kind === "body");
  const themes = extractCreatorScriptApprovedThemeSequence(input.approvedStrategy);
  if (bodySections.length < 2 || themes.length !== bodySections.length) {
    return input.plan;
  }
  const bodyIndexById = new Map(
    bodySections.map((section, index) => [section.id, index]),
  );
  return input.plan.map((section) => {
    if (section.kind !== "body") return section;
    const bodyIndex = bodyIndexById.get(section.id);
    if (bodyIndex === undefined) return section;
    const theme = themes[bodyIndex]!;
    const token = approvedThemeToken(theme);
    const otherThemeTokens = themes
      .filter((_, index) => index !== bodyIndex)
      .map((item) => `reserved_approved_theme:${approvedThemeToken(item)}`);
    const previousTheme = bodyIndex > 0 ? themes[bodyIndex - 1] : null;
    const laterThemes = themes.slice(bodyIndex + 1);
    return {
      ...section,
      role:
        `Develop the creator-approved theme "${theme}" as this section's primary intellectual territory while preserving its grounded structural function: ${section.role}`,
      centralQuestion:
        `What distinct insight about "${theme}" does the approved strategy require here, without substantively developing the other reserved themes?`,
      progression: previousTheme
        ? `Advance from the established theme "${previousTheme}" to "${theme}". Treat earlier themes as known and leave ${laterThemes.length > 0 ? `later themes (${laterThemes.join(", ")})` : "the final synthesis"} for their assigned sections. ${section.progression}`
        : `Begin the creator-approved thematic sequence with "${theme}". Leave later themes (${laterThemes.join(", ")}) for their assigned sections. ${section.progression}`,
      ownershipBoundary: {
        usage: "control_only_never_narrate" as const,
        owns: [...new Set([
          ...section.ownershipBoundary.owns,
          "approved_theme",
          `approved_theme:${token}`,
        ])],
        excludes: [...new Set([
          ...section.ownershipBoundary.excludes,
          ...otherThemeTokens,
        ])],
      },
    };
  });
}

function creatorScriptSentencePrefixKeys(value: string, prefixLength = 5) {
  return value
    .replace(/\r\n/gu, "\n")
    .split(/(?<=[.!?])\s+/u)
    .map((sentence) =>
      sentence
        .toLocaleLowerCase()
        .replace(/’/gu, "'")
        .replace(/[^\p{L}\p{N}']+/gu, " ")
        .trim()
        .split(/\s+/u)
        .filter(Boolean)
    )
    .filter((tokens) => tokens.length >= prefixLength)
    .map((tokens) => tokens.slice(0, prefixLength).join(" "));
}

export function creatorScriptAdditiveExpansionIntroducesLocalRepetition(input: {
  sectionText: string;
  additionalText: string;
}) {
  const existingPrefixes = new Set(
    creatorScriptSentencePrefixKeys(input.sectionText),
  );
  return creatorScriptSentencePrefixKeys(input.additionalText).some((prefix) =>
    existingPrefixes.has(prefix)
  );
}

function lexicalTokens(value: string) {
  return value
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter((token) => token.length >= 3 && !new Set([
      "and", "the", "for", "with", "from", "into", "that", "this",
      "ve", "ile", "icin", "bir", "bu", "olan",
    ]).has(token));
}

function approvedThemeTokenForSection(section: CreatorScriptSectionBudget) {
  return section.ownershipBoundary.owns
    .find((item) => item.startsWith("approved_theme:"))
    ?.slice("approved_theme:".length) || null;
}

export function createCreatorScriptSectionClaimAuthority(input: {
  editorialContext: ScriptPlannerEditorialContext;
  sectionPlan: readonly CreatorScriptSectionBudget[];
  permittedClaimIds: readonly string[];
}) {
  const permitted = new Set(input.permittedClaimIds);
  const claimSearchText = new Map(
    input.editorialContext.claims.map((claim) => [
      claim.claimId,
      claim.text,
    ] as const),
  );

  return input.sectionPlan.map((section) => {
    const themeToken = approvedThemeTokenForSection(section);
    if (!themeToken) {
      return {
        sectionId: section.id,
        mode: section.kind === "conclusion"
          ? "conceptual_only" as const
          : "global_grounded" as const,
        themeToken: null,
        permittedClaimIds: section.kind === "conclusion"
          ? []
          : [...input.permittedClaimIds],
      };
    }

    const themeTerms = lexicalTokens(themeToken.replace(/_/gu, " "));
    const matchingClaimIds = input.editorialContext.claims
      .filter((claim) => permitted.has(claim.claimId))
      .filter((claim) => {
        if (themeTerms.length === 0) return false;
        const haystack = new Set(lexicalTokens(claimSearchText.get(claim.claimId) || ""));
        return themeTerms.every((term) => haystack.has(term));
      })
      .map((claim) => claim.claimId)
      .toSorted((left, right) => left.localeCompare(right));

    return {
      sectionId: section.id,
      mode: matchingClaimIds.length > 0
        ? "theme_grounded" as const
        : "conceptual_only" as const,
      themeToken,
      permittedClaimIds: matchingClaimIds,
    };
  });
}

export type CreatorScriptBuildSectionLengthValidation = Readonly<{
  accepted: boolean;
  wordCount: number;
  minimumWords: number;
  targetWords: number;
  maximumWords: number;
  reason: "accepted" | "below_minimum" | "above_maximum";
}>;

export function validateCreatorScriptBuildGeneratedSectionLength(input: {
  value: unknown;
  budget: CreatorScriptSectionBudget;
}): CreatorScriptBuildSectionLengthValidation {
  const record =
    input.value && typeof input.value === "object" && !Array.isArray(input.value)
      ? input.value as Record<string, unknown>
      : null;
  const text = typeof record?.text === "string" ? record.text : "";
  const wordCount = countCreatorScriptWords(text);
  const reason =
    wordCount < input.budget.minimumWords
      ? "below_minimum"
      : wordCount > input.budget.maximumWords
        ? "above_maximum"
        : "accepted";
  return Object.freeze({
    accepted: reason === "accepted",
    wordCount,
    minimumWords: input.budget.minimumWords,
    targetWords: input.budget.targetWords,
    maximumWords: input.budget.maximumWords,
    reason,
  });
}

export function createCreatorScriptBuildSectionContinuationBand(
  validation: CreatorScriptBuildSectionLengthValidation,
) {
  if (validation.reason !== "below_minimum") return null;
  return Object.freeze({
    minimumWords: validation.targetWords - validation.wordCount,
    maximumWords: validation.maximumWords - validation.wordCount,
  });
}

export function getCreatorScriptBuildSectionContinuationMaxOutputTokens(
  maximumWords: number,
) {
  if (!Number.isInteger(maximumWords) || maximumWords < 1) return null;
  return Math.max(256, Math.ceil(maximumWords * 3) + 128);
}

export function getCreatorScriptBuildSectionContinuationSegmentMaximumWords(
  maximumWords: number,
) {
  if (!Number.isInteger(maximumWords) || maximumWords < 1) return null;
  return Math.min(24, maximumWords);
}

function continuationRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function creatorScriptBuildSectionContinuationIntroducesLocalRepetition(
  input: { previous: unknown; continuation: unknown },
) {
  const previous = continuationRecord(input.previous);
  const continuation = continuationRecord(input.continuation);
  const previousText =
    typeof previous?.text === "string" ? previous.text : "";
  const continuationText =
    typeof continuation?.text === "string" ? continuation.text : "";
  if (!previousText.trim() || !continuationText.trim()) return false;
  return creatorScriptAdditiveExpansionIntroducesLocalRepetition({
    sectionText: previousText,
    additionalText: continuationText,
  });
}

export function mergeCreatorScriptBuildSectionContinuation(
  previousValue: unknown,
  continuationValue: unknown,
) {
  const previous = continuationRecord(previousValue) || {};
  const continuation = continuationRecord(continuationValue) || {};
  const previousText =
    typeof previous.text === "string" ? previous.text : "";
  const continuationText =
    typeof continuation.text === "string" ? continuation.text.trim() : "";
  const separator =
    previousText && continuationText && !/\s$/u.test(previousText) ? " " : "";
  const previousClaimIds = Array.isArray(previous.claimIds)
    ? previous.claimIds.filter((value): value is string =>
      typeof value === "string"
    )
    : [];
  const continuationClaimIds = Array.isArray(continuation.claimIds)
    ? continuation.claimIds.filter((value): value is string =>
      typeof value === "string"
    )
    : [];
  return {
    heading: previous.heading ?? null,
    text: `${previousText}${separator}${continuationText}`,
    claimIds: [...new Set([...previousClaimIds, ...continuationClaimIds])],
  };
}

export type CreatorScriptBuildSectionContinuationPrefixSelection = Readonly<{
  accepted: boolean;
  value: Readonly<Record<string, unknown>> | null;
  retainedSegmentCount: number;
  reason:
    | "accepted"
    | "segments_invalid"
    | "sentence_incomplete"
    | "local_repetition"
    | "below_minimum"
    | "above_maximum";
}>;

function continuationSegmentEndsAtSentenceBoundary(text: string) {
  return /[.!?…][\p{Pe}\p{Pf}"']*$/u.test(text.trim());
}

export function selectCreatorScriptBuildSectionContinuationPrefix(input: {
  previous: unknown;
  continuation: unknown;
  budget: CreatorScriptSectionBudget;
}): CreatorScriptBuildSectionContinuationPrefixSelection {
  const continuation = continuationRecord(input.continuation);
  const segments = continuation?.segments;
  if (!Array.isArray(segments) || segments.length === 0) {
    return Object.freeze({
      accepted: false,
      value: null,
      retainedSegmentCount: 0,
      reason: "segments_invalid",
    });
  }

  const retained: Array<{ text: string; claimIds: string[] }> = [];
  let lastReason: CreatorScriptBuildSectionContinuationPrefixSelection["reason"] =
    "below_minimum";
  let selected: CreatorScriptBuildSectionContinuationPrefixSelection | null =
    null;

  for (const value of segments) {
    const segment = continuationRecord(value);
    const text = typeof segment?.text === "string" ? segment.text.trim() : "";
    const claimIds = Array.isArray(segment?.claimIds) &&
        segment.claimIds.every((claimId) => typeof claimId === "string")
      ? [...segment.claimIds] as string[]
      : null;
    if (!text || !claimIds) {
      lastReason = "segments_invalid";
      break;
    }
    if (!continuationSegmentEndsAtSentenceBoundary(text)) {
      lastReason = "sentence_incomplete";
      break;
    }

    const retainedContinuation = {
      text: retained.map((item) => item.text).join(" "),
      claimIds: [...new Set(retained.flatMap((item) => item.claimIds))],
    };
    const repetitionAuthority = retained.length > 0
      ? mergeCreatorScriptBuildSectionContinuation(
          input.previous,
          retainedContinuation,
        )
      : input.previous;
    if (
      creatorScriptBuildSectionContinuationIntroducesLocalRepetition({
        previous: repetitionAuthority,
        continuation: { text, claimIds },
      })
    ) {
      lastReason = "local_repetition";
      break;
    }

    const candidateSegments = [...retained, { text, claimIds }];
    const candidateContinuation = {
      text: candidateSegments.map((item) => item.text).join(" "),
      claimIds: [...new Set(candidateSegments.flatMap((item) => item.claimIds))],
    };
    const merged = mergeCreatorScriptBuildSectionContinuation(
      input.previous,
      candidateContinuation,
    );
    const validation = validateCreatorScriptBuildGeneratedSectionLength({
      value: merged,
      budget: input.budget,
    });
    if (validation.reason === "above_maximum") {
      lastReason = "above_maximum";
      break;
    }

    retained.push({ text, claimIds });
    lastReason = validation.reason;
    if (validation.accepted) {
      selected = Object.freeze({
        accepted: true,
        value: Object.freeze(merged),
        retainedSegmentCount: retained.length,
        reason: "accepted",
      });
    }
  }

  return selected || Object.freeze({
    accepted: false,
    value: null,
    retainedSegmentCount: retained.length,
    reason: lastReason,
  });
}

// Candidate is deterministic only. Real dispatch, ledger and final semantic
// admission must remain with the canonical operation and review coordinators.
export function selectHistoricallyCompatibleContinuation(input: {
 previous: unknown;
 continuation: unknown;
 budget: CreatorScriptSectionBudget;
 permittedClaimIds: readonly string[];
}) {
 const known = new Set(input.permittedClaimIds);
 const initial = continuationRecord(input.previous);
 const proposed = continuationRecord(input.continuation);
 const validIds = (value: unknown): boolean =>
    Array.isArray(value) && value.every(id => typeof id === "string" && known.has(id));
 if (!initial || !validIds(initial.claimIds) || !Array.isArray(proposed?.segments) ||
     proposed.segments.some(value => !validIds(continuationRecord(value)?.claimIds))) {
   return Object.freeze({accepted:false, value:null, retainedSegmentCount:0, reason:"claim_outside_authority" as const});
 }
 return selectCreatorScriptBuildSectionContinuationPrefix(input);
}
