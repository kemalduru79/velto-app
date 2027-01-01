import type { OpenAI } from "openai";
import {
  CREATOR_OPENAI_RESPONSES_MODELS,
  CREATOR_OPENAI_RESPONSES_PRICE_AS_OF,
  CREATOR_OPENAI_RESPONSES_PRICE_VERSION,
} from "../economics/pricingCatalog.ts";
import type { EconomicCostResult } from "../economics/types.ts";
import { parseCreatorScriptBuildModelJson } from "./creatorScriptBuildProviderContract.ts";
import {
  CreatorResponsesCountError, CREATOR_RESPONSES_API_PROFILE, CREATOR_RESPONSES_CERTIFICATE_MAX_AGE_MS, createCreatorInputCountingRequest,
  creatorResponsesSha256, type CreatorInputCertificate, type CreatorInputCertificationRequest,
} from "./creatorScriptBuildInputCertification.ts";


const profiles = CREATOR_OPENAI_RESPONSES_MODELS;
type Model = keyof typeof profiles;
type Request = OpenAI.Responses.ResponseCreateParamsNonStreaming;
type Response = OpenAI.Responses.Response & { _request_id?: string | null };

export type CreatorScriptBuildOpenAIRequest = Readonly<{
  ownerId: string;
  projectId: string;
  operationType: string;
  logicalOperationId: string;
  system: string;
  user: unknown;
  schemaName: string;
  schema: Record<string, unknown>;
  temperature?: number;
  model?: string;
  reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max";
}>;

export type CreatorPaidAttempt = Readonly<{
  ownerId: string;
  projectId: string;
  buildId: string;
  logicalOperationId: string;
  operationType: string;
  attemptKey: string;
  requestSha256: string;
  provider: "openai" | "exa";
  model: string;
  pricingVersion: string;
  certificate?: CreatorInputCertificate;
  outputBound?: number;
  reservedMicroUsd: number;
}>;

export type CreatorPaidSettlement = {
  providerRequestId: string | null;
} & ({
  state: "settled";
  cost: EconomicCostResult;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
  cacheWrite30mTokens?: number;
  cacheWrite12hTokens?: number;
  billedMicroUsd: number;
} | {
  state: "unresolved";
  reason: "DISPATCH_OUTCOME_UNKNOWN" | "USAGE_OR_TARIFF_UNVERIFIED" | "CERTIFICATE_EXPIRED_BEFORE_SEND";
});

export type CreatorPaidLedger = Readonly<{
  reserve: (input: CreatorPaidAttempt) => Promise<{ attemptKey: string; reservationId: string; dispatchBeforeMs: number } | null>;
  reconcile: (input: CreatorPaidAttempt & CreatorPaidSettlement & { reservationId: string }) => Promise<void>;
}>;

export type CreatorScriptBuildResponsesBudget = CreatorPaidLedger & Readonly<{
  buildId: string;
  ownerId: string;
  projectId: string;
  tariff: typeof CREATOR_OPENAI_RESPONSES_PRICE_VERSION;
  editorialModel?: "gpt-6-luna";
  operationLimits: Readonly<Partial<Record<string, Readonly<{
    model: Model;
    maxInputTokens: number;
    maxOutputTokens: number;
  }>>>>;
  certifyInputUpperBound: (request: CreatorInputCertificationRequest) =>
    CreatorInputCertificate | Promise<CreatorInputCertificate | null> | null;
}>;

export class CreatorScriptBuildBudgetError extends Error {
  readonly code: string;
  readonly uncertain: boolean;
  readonly diagnostics: Readonly<Record<string, string | number | boolean | null>>;

  constructor(code: string, uncertain: boolean, diagnostics: Record<string, string | number | boolean | null> = {}) {
    super(code);
    this.name = "CreatorScriptBuildBudgetError";
    this.code = code;
    this.uncertain = uncertain;
    this.diagnostics = Object.freeze({ ...diagnostics });
  }
}

const denied = (reason: string, uncertain = false, diagnostics: Record<string, string | number | boolean | null> = {}): never => {
  throw new CreatorScriptBuildBudgetError(`CREATOR_SCRIPT_BUILD_${reason}`, uncertain, diagnostics);
};
const digest = creatorResponsesSha256;
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;

function resolveModel(configured: string): Model {
  const model = configured === "gpt-4.1-mini" ? "gpt-4.1-mini-2025-04-14" : configured;
  if (Object.hasOwn(profiles, model)) return model as Model;
  return denied("MODEL_TARIFF_UNVERIFIED");
}

function rates(model: Model, inputTokens: number) {
  const profile = profiles[model];
  return "longAbove" in profile && inputTokens > profile.longAbove ? profile.long : profile.short;
}

export function quoteCreatorResponsesMicroUsd(model: Model, inputBound: number, outputBound: number) {
  const profile = profiles[model];
  if (!profile || !positive(inputBound) || !positive(outputBound) ||
      outputBound > profile.outputTokens || inputBound + outputBound > profile.contextTokens) {
    return denied("OPERATION_TOKEN_LIMITS_UNVERIFIED");
  }
  const tariff = rates(model, inputBound);
  return Math.ceil((inputBound * Math.max(tariff.input, tariff.cached, tariff.write30m, tariff.write12h) +
    outputBound * tariff.output) / 1_000);
}

async function prepareRequest(input: CreatorScriptBuildOpenAIRequest, budget: CreatorScriptBuildResponsesBudget) {
  if (budget.tariff !== CREATOR_OPENAI_RESPONSES_PRICE_VERSION || !budget.buildId ||
      budget.ownerId !== input.ownerId || budget.projectId !== input.projectId || !input.logicalOperationId) {
    return denied("BUDGET_SCOPE_UNVERIFIED");
  }
  const model = resolveModel(input.model || budget.editorialModel || process.env.OPENAI_MODEL || "gpt-4.1-mini");
  const profile = profiles[model];
  const limits = Object.hasOwn(budget.operationLimits, input.operationType) ?
    budget.operationLimits[input.operationType] : undefined;
  if (!limits || limits.model !== model || !positive(limits.maxInputTokens) ||
      !positive(limits.maxOutputTokens) || limits.maxOutputTokens > profile.outputTokens ||
      limits.maxInputTokens + limits.maxOutputTokens > profile.contextTokens) {
    return denied("OPERATION_TOKEN_LIMITS_UNVERIFIED");
  }
  const inputLimit = limits.maxInputTokens;
  const outputBound = limits.maxOutputTokens;
  if (model === "gpt-6-luna" && (input.reasoningEffort !== undefined || input.temperature !== 0) ||
      model === "gpt-6.1-sol" && (input.temperature !== undefined || input.reasoningEffort !== "medium") ||
      !profile.reasoning && input.reasoningEffort !== undefined) {
    return denied("MODEL_REQUEST_OPTIONS_INCOMPATIBLE");
  }
  const user = JSON.stringify(input.user);
  if (user === undefined) return denied("MODEL_INPUT_INVALID");
  const effort = model === "gpt-6-luna" ? "low" : input.reasoningEffort;
  const body = JSON.stringify({
    model,
    input: [{ type: "message", role: "system", content: input.system }, { type: "message", role: "user", content: user }],
    text: { format: { type: "json_schema", name: input.schemaName, strict: true, schema: input.schema } },
    truncation: "disabled",
    service_tier: "default",
    store: false,
    max_output_tokens: outputBound,
    ...(!profile.reasoning && input.temperature !== undefined ? { temperature: input.temperature } : {}),
    ...(effort ? { reasoning: { effort } } : {}),
  } satisfies Request);
  const requestSha256 = digest(body);
  const certification = { ownerId: input.ownerId, projectId: input.projectId, buildId: budget.buildId,
    operationType: input.operationType, logicalOperationId: input.logicalOperationId,
    model, body, requestSha256, apiProfile: CREATOR_RESPONSES_API_PROFILE } as const;
  const countRequestSha256 = digest(JSON.stringify(createCreatorInputCountingRequest(certification)));
  let count: Awaited<ReturnType<typeof budget.certifyInputUpperBound>>;
  try { count = await budget.certifyInputUpperBound(certification); }
  catch (error) {
    return denied("INPUT_TOKEN_BOUND_UNVERIFIED", false, error instanceof CreatorResponsesCountError
      ? { ...error.diagnostics } : { countPhase: "CERTIFIER_UNCLASSIFIED" });
  }
  const now = Date.now();
  if (!count || count.requestSha256 !== requestSha256 || count.countRequestSha256 !== countRequestSha256 ||
      !count.countAttemptId || count.apiProfile !== certification.apiProfile || count.model !== model || !positive(count.tokens) ||
      !positive(count.issuedAtMs) || !positive(count.expiresAtMs) || count.issuedAtMs > now ||
      count.expiresAtMs <= now || count.expiresAtMs - count.issuedAtMs > CREATOR_RESPONSES_CERTIFICATE_MAX_AGE_MS) {
    return denied("INPUT_TOKEN_BOUND_UNVERIFIED", false, { countPhase: "CERTIFICATE_INVALID_OR_EXPIRED" });
  }
  if (count.tokens > inputLimit) return denied("INPUT_TOKEN_CAPACITY_EXCEEDED");
  const certificate = Object.freeze({ ...count });
  const attemptKey = "creator-script-build:openai:" +
    digest(JSON.stringify([input.ownerId, input.projectId, budget.buildId, input.logicalOperationId, 1]));
  const identity: CreatorPaidAttempt = Object.freeze({
    ownerId: input.ownerId,
    projectId: input.projectId,
    buildId: budget.buildId,
    logicalOperationId: input.logicalOperationId,
    operationType: input.operationType,
    attemptKey,
    requestSha256,
    model,
    provider: "openai",
    pricingVersion: budget.tariff,
    reservedMicroUsd: quoteCreatorResponsesMicroUsd(model, certificate.tokens, outputBound),
    certificate, outputBound,
  });
  return { body, identity, inputBound: certificate.tokens, outputBound, model, certificate };
}

function tallyUsage(response: Response, prepared: Awaited<ReturnType<typeof prepareRequest>>): CreatorPaidSettlement {
  const providerRequestId = response._request_id || response.id || null;
  const unresolved = { state: "unresolved", reason: "USAGE_OR_TARIFF_UNVERIFIED", providerRequestId } as const;
  const { model } = prepared;
  const usage = response.usage;
  if (!usage || !providerRequestId || response.model !== model || response.service_tier !== "default") return unresolved;
  const { input_tokens: input, output_tokens: output, total_tokens: total } = usage;
  const details = usage.input_tokens_details;
  const cached = details?.cached_tokens;
  const writes = details?.cache_write_tokens ?? (profiles[model].reasoning ? NaN : 0);
  const reasoning = usage.output_tokens_details?.reasoning_tokens;
  if (cached === undefined || reasoning === undefined ||
      ![input, output, total, cached, writes, reasoning].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !input || output > prepared.outputBound || input > prepared.inputBound ||
      input + output !== total || cached + writes > input || reasoning > output) return unresolved;

  // The SDK exposes aggregate writes. Where the API returns a lifetime split,
  // require it to reconcile. An undisclosed premium split is unresolved.
  const writeDetails = (details as typeof details & {
    cache_write_tokens_details?: { ttl_30m_tokens?: number; ttl_12h_tokens?: number };
  }).cache_write_tokens_details;
  const first = writeDetails?.ttl_30m_tokens ?? 0;
  const extended = writeDetails?.ttl_12h_tokens ?? 0;
  if (![first, extended].every(n => Number.isSafeInteger(n) && n >= 0) || first + extended !== writes) return unresolved;
  const rate = rates(model, input);
  const components = {
    input: (input - cached - writes) * rate.input / 1_000_000_000,
    cachedInput: cached * rate.cached / 1_000_000_000,
    shortCacheWrite: first * rate.write30m / 1_000_000_000,
    extendedCacheWrite: extended * rate.write12h / 1_000_000_000,
    output: output * rate.output / 1_000_000_000,
  };
  const thousandthsMicroUsd = (input - cached - writes) * rate.input + cached * rate.cached +
    first * rate.write30m + extended * rate.write12h + output * rate.output;
  const billedMicroUsd = Math.ceil(thousandthsMicroUsd / 1_000);
  if (billedMicroUsd > prepared.identity.reservedMicroUsd) return unresolved;
  const cost: EconomicCostResult = {
    costStatus: "exact", providerCostUsd: thousandthsMicroUsd / 1_000_000_000,
    components, reason: "Reported Responses usage at the pinned tariff.",
    pricingVersion: CREATOR_OPENAI_RESPONSES_PRICE_VERSION, pricingAsOf: CREATOR_OPENAI_RESPONSES_PRICE_AS_OF, currency: "USD",
  };
  return { state: "settled", providerRequestId, cost, inputTokens: input, outputTokens: output,
    reasoningTokens: reasoning, cachedInputTokens: cached, cacheWrite30mTokens: first, cacheWrite12hTokens: extended, billedMicroUsd };
}

export async function executeBudgetedCreatorScriptBuildResponse(
  input: CreatorScriptBuildOpenAIRequest,
  budget: CreatorScriptBuildResponsesBudget | undefined,
  send: (body: Request, options: { maxRetries: 0 }, beforeNetworkDispatch: () => void) => Promise<Response>,
) {
  if (!budget) return denied("DURABLE_BUDGET_UNAVAILABLE");
  const preparationStarted = performance.now();
  const wallStarted = Date.now();
  const prepared = await prepareRequest(input, budget);
  const options = { maxRetries: 0 } as const;
  const { identity } = prepared;
  const held = await budget.reserve(identity).catch(() => denied("BUDGET_RESERVATION_UNCONFIRMED", true));
  if (!held) return denied("BUDGET_RESERVATION_DENIED");
  if (!held.reservationId || held.attemptKey !== identity.attemptKey || !positive(held.dispatchBeforeMs)) {
    return denied("BUDGET_RESERVATION_UNCONFIRMED", true);
  }
  const reconcile = async (settlement: CreatorPaidSettlement) => {
    try {
      await budget.reconcile({ ...identity, reservationId: held.reservationId, ...settlement });
    } catch {
      return denied("BUDGET_RECONCILIATION_UNCONFIRMED", true);
    }
  };

  const { issuedAtMs, expiresAtMs } = prepared.certificate;
  const deadline = Math.min(expiresAtMs, held.dispatchBeforeMs);
  const expired = new Error("CERTIFICATE_EXPIRED_BEFORE_SEND");
  const duplicate = new Error("DUPLICATE_PROVIDER_DISPATCH");
  let lastWall = wallStarted;
  let attempted = false;
  const assertCurrent = () => {
    const wall = Date.now();
    const upperBound = issuedAtMs + 1 + (performance.now() - preparationStarted);
    if (wall < lastWall || wall < issuedAtMs || Math.max(wall, upperBound) >= deadline) throw expired;
    lastWall = wall;
  };
  const beforeNetworkDispatch = () => {
    if (attempted) throw duplicate;
    assertCurrent();
    attempted = true;
  };
  let response: Response;
  try {
    const body = JSON.parse(prepared.body) as Request;
    assertCurrent();
    response = await send(body, options, beforeNetworkDispatch);
  } catch (error) {
    if (error === expired && !attempted) {
      await reconcile({ state: "unresolved", providerRequestId: null, reason: "CERTIFICATE_EXPIRED_BEFORE_SEND" });
      return denied("INPUT_TOKEN_BOUND_EXPIRED_AFTER_RESERVATION", true);
    }
    await reconcile({ state: "unresolved", providerRequestId: null, reason: "DISPATCH_OUTCOME_UNKNOWN" });
    return denied("PROVIDER_DISPATCH_UNRESOLVED", true);
  }

  const settlement = tallyUsage(response, prepared);
  await reconcile(settlement);
  if (settlement.state !== "settled") return denied("PROVIDER_USAGE_UNRESOLVED", true);
  if (response.status !== "completed" || response.incomplete_details || response.error) {
    return denied("PROVIDER_RESPONSE_INCOMPLETE");
  }
  if (!Array.isArray(response.output) ||
      response.output.some(item => item.type !== "message" && item.type !== "reasoning")) {
    return denied("PROVIDER_RESPONSE_REFUSED_OR_INVALID");
  }
  const [message, ...extra] = response.output.filter(item => item.type === "message");
  if (!message || extra.length || message.status !== "completed" || message.role !== "assistant" ||
      !Array.isArray(message.content) || !message.content.length ||
      !message.content.every((content): content is OpenAI.Responses.ResponseOutputText =>
        content.type === "output_text" && typeof content.text === "string")) {
    return denied("PROVIDER_RESPONSE_REFUSED_OR_INVALID");
  }
  const parsed = parseCreatorScriptBuildModelJson(message.content.map(content => content.text).join(""));
  return { parsed, requestId: response._request_id ?? null, responseId: response.id || null };
}
