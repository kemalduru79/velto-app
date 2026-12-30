import "server-only";

import OpenAI from "openai";
import { createServerSupabaseClient } from "../supabase/server";
import { CREATOR_OPENAI_RESPONSES_PRICE_VERSION } from "../economics/pricingCatalog.ts";
import { createCreatorResponsesInputCertifier, type CreatorCountLedger } from "./creatorScriptBuildInputCertification.ts";
import type { CreatorPaidLedger, CreatorScriptBuildResponsesBudget } from "./creatorScriptBuildOpenAIBudget.ts";
import { CREATOR_EXA_SEARCH_TARIFF, type CreatorExaBudget } from "./creatorScriptBuildExaBudget.ts";

type BuildScope = { ownerId: string; projectId: string; buildId: string };
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
const validUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const object = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

export function creatorScriptBudgetLedger(rpc: Rpc): CreatorPaidLedger {
  return {
    async reserve(input) {
      const result = await rpc("velto_script_budget_reserve_v1", { p: input });
      if (result.error) throw new Error("CREATOR_SCRIPT_BUDGET_RESERVATION_RPC_FAILED");
      if (result.data === null) return null;
      const receipt = object(result.data);
      if (typeof receipt?.attemptKey !== "string" || typeof receipt.reservationId !== "string" ||
          !validUuid(receipt.reservationId) || typeof receipt.dispatchBeforeMs !== "number" ||
          !Number.isSafeInteger(receipt.dispatchBeforeMs)) throw new Error("CREATOR_SCRIPT_BUDGET_RESERVATION_RECEIPT_INVALID");
      return { attemptKey: receipt.attemptKey, reservationId: receipt.reservationId, dispatchBeforeMs: receipt.dispatchBeforeMs };
    },
    async reconcile(input) {
      const settlement = input.state === "settled" ? {
        state: input.state, providerRequestId: input.providerRequestId, billedMicroUsd: input.billedMicroUsd,
        providerCostUsd: input.cost.providerCostUsd, inputTokens: input.inputTokens, outputTokens: input.outputTokens,
        reasoningTokens: input.reasoningTokens, cachedInputTokens: input.cachedInputTokens,
        cacheWrite30mTokens: input.cacheWrite30mTokens, cacheWrite12hTokens: input.cacheWrite12hTokens,
      } : { state: input.state, providerRequestId: input.providerRequestId, reason: input.reason };
      const { reservationId, ownerId, buildId, attemptKey, requestSha256 } = input;
      const result = await rpc("velto_script_budget_reconcile_v1", {
        p: { reservationId, ownerId, buildId, attemptKey, requestSha256, settlement },
      });
      if (result.error || result.data !== true) throw new Error("CREATOR_SCRIPT_BUDGET_SETTLEMENT_RPC_UNCONFIRMED");
    },
  };
}

export function creatorScriptCountLedger(rpc: Rpc): CreatorCountLedger {
  return {
    async admit(input) {
      const result = await rpc("velto_script_budget_count_admit_v1", { p: input });
      if (result.error) throw new Error("CREATOR_RESPONSES_COUNT_ADMISSION_RPC_FAILED");
      if (result.data === null) return null;
      const receipt = object(result.data);
      if (typeof receipt?.countAttemptId !== "string" || !validUuid(receipt.countAttemptId) ||
          receipt.requestSha256 !== input.requestSha256 || receipt.countRequestSha256 !== input.countRequestSha256 ||
          typeof receipt.issuedAtMs !== "number" || typeof receipt.expiresAtMs !== "number") {
        throw new Error("CREATOR_RESPONSES_COUNT_ADMISSION_RECEIPT_INVALID");
      }
      return { countAttemptId: receipt.countAttemptId, issuedAtMs: receipt.issuedAtMs, expiresAtMs: receipt.expiresAtMs };
    },
    async certify(input) {
      const result = await rpc("velto_script_budget_count_certify_v1", { p: input });
      if (result.error) throw new Error("CREATOR_RESPONSES_COUNT_CERTIFICATION_RPC_FAILED");
      return result.data === true;
    },
  };
}

function operationLimits(value: unknown) {
  const data = object(value);
  if (!data) throw new Error("CREATOR_SCRIPT_BUDGET_LIMITS_INVALID");
  const entries = Object.entries(data).map(([operation, raw]) => {
    const limits = object(raw);
    const model = limits?.model;
    const maxInputTokens = limits?.maxInputTokens;
    const maxOutputTokens = limits?.maxOutputTokens;
    if (!/^creator_script_build_[a-z_]+$/.test(operation) ||
        (model !== "gpt-6-luna" && model !== "gpt-6.1-sol") ||
        typeof maxInputTokens !== "number" || typeof maxOutputTokens !== "number" ||
        !Number.isSafeInteger(maxInputTokens) || !Number.isSafeInteger(maxOutputTokens) ||
        maxInputTokens < 1 || maxOutputTokens < 1) {
      throw new Error("CREATOR_SCRIPT_BUDGET_LIMITS_INVALID");
    }
    return [operation, Object.freeze({ model, maxInputTokens, maxOutputTokens })] as const;
  });
  return Object.freeze(Object.fromEntries(entries));
}

export async function loadCreatorScriptBuildBudgets(scope: BuildScope) {
  if (process.env.VELTO_CREATOR_SCRIPT_ECONOMIC_ACTIVATION !== "true" ||
      process.env.VELTO_CREATOR_SCRIPT_EDITORIAL_MODEL !== "gpt-6-luna" ||
      (process.env.OPENAI_SCRIPT_MODEL || "gpt-6.1-sol") !== "gpt-6.1-sol" ||
      ![scope.ownerId, scope.projectId, scope.buildId].every(validUuid)) return {};

  const client = createServerSupabaseClient();
  const rpc: Rpc = (name, args) => client.rpc(name, args);
  const result = await rpc("velto_script_budget_scope_v1", {
    p_owner: scope.ownerId, p_project: scope.projectId, p_build: scope.buildId,
  });
  if (result.error) throw new Error("CREATOR_SCRIPT_BUDGET_SCOPE_RPC_FAILED");
  const data = object(result.data);
  if (!data || data.openaiTariff !== CREATOR_OPENAI_RESPONSES_PRICE_VERSION ||
      data.countApproved !== true || typeof data.countRequestLimit !== "number" ||
      !Number.isSafeInteger(data.countRequestLimit) || data.countRequestLimit < 1 || (data.exaTariff !== null && data.exaTariff !== CREATOR_EXA_SEARCH_TARIFF)) return {};

  const ledger = creatorScriptBudgetLedger(rpc);
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return {};
  const responsesBudget: CreatorScriptBuildResponsesBudget = {
    ...scope, ...ledger,
    tariff: CREATOR_OPENAI_RESPONSES_PRICE_VERSION, editorialModel: "gpt-6-luna",
    operationLimits: operationLimits(data.operationLimits),
    certifyInputUpperBound: createCreatorResponsesInputCertifier(creatorScriptCountLedger(rpc), (body, options) =>
      new OpenAI({ apiKey, baseURL: "https://api.openai.com/v1" }).responses.inputTokens.count(body, options)),
  };
  const normalBuildRequirements = {
    creator_script_build_editorial_proposal: "gpt-6-luna",
    creator_script_build_claim_origin_adjudication: "gpt-6-luna",
    creator_script_build_editorial_grounding: "gpt-6-luna",
    creator_script_build_grounding_partition: "gpt-6-luna",
    creator_script_build_grounding_coverage: "gpt-6-luna",
    creator_script_build_primary_coverage_selection: "gpt-6-luna",
    creator_script_build_script_generation: "gpt-6.1-sol",
    creator_script_build_script_repair: "gpt-6.1-sol",
    creator_script_build_final_semantic_review: "gpt-6.1-sol",
  } as const;
  const completeBuildScope = Object.entries(normalBuildRequirements).every(([op, model]) =>
    responsesBudget.operationLimits[op]?.model === model);
  const exaBudget: CreatorExaBudget | undefined = completeBuildScope &&
    data.exaTariff === CREATOR_EXA_SEARCH_TARIFF && process.env.EXA_API_KEY ?
    { ...scope, ...ledger, tariff: CREATOR_EXA_SEARCH_TARIFF } : undefined;
  return { responsesBudget, exaBudget };
}
