import { createHash } from "node:crypto";
import type { OpenAI } from "openai";
import type { InputTokenCountParams } from "openai/resources/responses/input-tokens";
import { CREATOR_OPENAI_RESPONSES_MODELS } from "../economics/pricingCatalog.ts";

export type CreatorResponsesModel = keyof typeof CREATOR_OPENAI_RESPONSES_MODELS;
export type CreatorResponsesRequest = OpenAI.Responses.ResponseCreateParamsNonStreaming;
export const CREATOR_RESPONSES_API_PROFILE = "openai-responses-standard-global-json-schema-v2";
export const CREATOR_RESPONSES_CERTIFICATE_MAX_AGE_MS = 60_000;

export type CreatorInputCertificationRequest = Readonly<{
  ownerId: string;
  projectId: string;
  buildId: string;
  operationType: string;
  logicalOperationId: string;
  model: CreatorResponsesModel;
  body: string;
  requestSha256: string;
  apiProfile: typeof CREATOR_RESPONSES_API_PROFILE;
}>;

export type CreatorInputCertificate = Readonly<{
  countAttemptId: string;
  model: CreatorResponsesModel;
  requestSha256: string;
  countRequestSha256: string;
  apiProfile: typeof CREATOR_RESPONSES_API_PROFILE;
  tokens: number;
  issuedAtMs: number;
  expiresAtMs: number;
}>;

export function creatorResponsesSha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function createCreatorInputCountingRequest(input: CreatorInputCertificationRequest) {
  if (input.apiProfile !== CREATOR_RESPONSES_API_PROFILE ||
      creatorResponsesSha256(input.body) !== input.requestSha256) throw new Error("CREATOR_RESPONSES_COUNT_IDENTITY_INVALID");
  const body = JSON.parse(input.body) as CreatorResponsesRequest;
  const permitted = new Set(["model", "input", "text", "reasoning", "truncation", "service_tier",
    "max_output_tokens", "temperature", "store"]);
  if (Object.keys(body).some(key => !permitted.has(key)) || body.model !== input.model ||
      !Array.isArray(body.input) || body.input.length !== 2 ||
      body.input[0]?.type !== "message" || body.input[0].role !== "system" ||
      body.input[1]?.type !== "message" || body.input[1].role !== "user" ||
      typeof body.input[0].content !== "string" || typeof body.input[1].content !== "string" ||
      body.text?.format?.type !== "json_schema" || body.text.format.strict !== true ||
      body.truncation !== "disabled" || body.service_tier !== "default" || body.store !== false) {
    throw new Error("CREATOR_RESPONSES_COUNT_CONFIGURATION_UNSUPPORTED");
  }
  return {
    model: input.model, input: body.input, text: body.text, truncation: body.truncation,
    ...(body.reasoning ? { reasoning: body.reasoning } : {}),
  } satisfies InputTokenCountParams;
}

type CountAdmission = Omit<CreatorInputCertificationRequest, "body"> & { countRequestSha256: string };
type CountReceipt = Pick<CreatorInputCertificate, "countAttemptId" | "issuedAtMs" | "expiresAtMs">;

export type CreatorCountLedger = Readonly<{
  admit: (input: CountAdmission) => Promise<CountReceipt | null>;
  certify: (input: CountAdmission & { countAttemptId: string; tokens: number }) => Promise<boolean>;
}>;

export class CreatorResponsesCountError extends Error {
  readonly diagnostics: Readonly<Record<string, string | number | boolean | null>>;
  constructor(message: string, phase: string, details: Record<string, string | number | boolean | null> = {}) {
    super(message);
    this.name = "CreatorResponsesCountError";
    this.diagnostics = Object.freeze({ countPhase: phase, ...details });
  }
}

export function createCreatorResponsesInputCertifier(
  ledger: CreatorCountLedger,
  count: (body: InputTokenCountParams, options: { maxRetries: 0; timeout: number; fetchOptions: { redirect: "error" } }) =>
    Promise<{ object: string; input_tokens: number }>,
  now = Date.now,
) {
  return async (input: CreatorInputCertificationRequest): Promise<CreatorInputCertificate> => {
    const body = createCreatorInputCountingRequest(input);
    const countRequestSha256 = creatorResponsesSha256(JSON.stringify(body));
    const { ownerId, projectId, buildId, operationType, logicalOperationId, model, requestSha256, apiProfile } = input;
    const admission = { ownerId, projectId, buildId, operationType, logicalOperationId, model,
      requestSha256, countRequestSha256, apiProfile };
    let receipt: CountReceipt | null;
    try { receipt = await ledger.admit(admission); }
    catch { throw new CreatorResponsesCountError("CREATOR_RESPONSES_COUNT_ADMISSION_UNCONFIRMED", "ADMISSION_RPC_OR_RECEIPT_ERROR"); }
    const observedAt = now();
    if (!receipt || !Number.isSafeInteger(receipt.issuedAtMs) || !Number.isSafeInteger(receipt.expiresAtMs) ||
        receipt.issuedAtMs > observedAt || receipt.expiresAtMs <= observedAt ||
        receipt.expiresAtMs - receipt.issuedAtMs > CREATOR_RESPONSES_CERTIFICATE_MAX_AGE_MS) {
      const future = receipt && Number.isSafeInteger(receipt.issuedAtMs) && receipt.issuedAtMs > observedAt;
      throw new CreatorResponsesCountError("CREATOR_RESPONSES_COUNT_ADMISSION_UNCONFIRMED",
        future ? "ADMISSION_FUTURE_CLOCK" : "ADMISSION_DENIED_OR_INVALID",
        future ? { clockDeltaMs: Math.min(600000, (receipt?.issuedAtMs ?? observedAt) - observedAt) } : {});
    }
    // A committed claim is consumed even if dispatch, the response or certification is uncertain.
    let result: Awaited<ReturnType<typeof count>>;
    try {
      result = await count(body, { maxRetries: 0, timeout: receipt.expiresAtMs - observedAt,
        fetchOptions: { redirect: "error" } });
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      const code = (error as { code?: unknown } | null)?.code;
      const safeCodes = ["model_not_found", "invalid_api_key", "insufficient_quota", "rate_limit_exceeded",
        "invalid_request_error", "unsupported_parameter", "invalid_json_schema", "server_error", "context_length_exceeded"];
      throw new CreatorResponsesCountError("CREATOR_RESPONSES_COUNT_INVALID_OR_EXPIRED", "PROVIDER_COUNT_ERROR", {
        providerHttpStatus: typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
        providerCode: typeof code === "string" && safeCodes.includes(code) ? code : null,
      });
    }
    if (result.object !== "response.input_tokens" || !Number.isSafeInteger(result.input_tokens) ||
        result.input_tokens <= 0 || now() >= receipt.expiresAtMs) {
      throw new CreatorResponsesCountError("CREATOR_RESPONSES_COUNT_INVALID_OR_EXPIRED",
        now() >= receipt.expiresAtMs ? "PROVIDER_COUNT_EXPIRED" : "PROVIDER_COUNT_INVALID_RESPONSE");
    }
    const tokens = result.input_tokens;
    let certified: boolean;
    try { certified = await ledger.certify({ ...admission, countAttemptId: receipt.countAttemptId, tokens }); }
    catch { throw new CreatorResponsesCountError("CREATOR_RESPONSES_COUNT_CERTIFICATION_UNCONFIRMED", "CERTIFICATION_RPC_ERROR"); }
    if (certified !== true || now() >= receipt.expiresAtMs) {
      throw new CreatorResponsesCountError("CREATOR_RESPONSES_COUNT_CERTIFICATION_UNCONFIRMED",
        certified !== true ? "CERTIFICATION_DENIED" : "CERTIFICATION_EXPIRED");
    }
    return Object.freeze({ ...receipt, model, requestSha256, countRequestSha256, apiProfile, tokens });
  };
}
