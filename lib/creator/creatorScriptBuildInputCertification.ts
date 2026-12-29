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
    const receipt = await ledger.admit(admission);
    const observedAt = now();
    if (!receipt || !Number.isSafeInteger(receipt.issuedAtMs) || !Number.isSafeInteger(receipt.expiresAtMs) ||
        receipt.issuedAtMs > observedAt || receipt.expiresAtMs <= observedAt ||
        receipt.expiresAtMs - receipt.issuedAtMs > CREATOR_RESPONSES_CERTIFICATE_MAX_AGE_MS) {
      throw new Error("CREATOR_RESPONSES_COUNT_ADMISSION_UNCONFIRMED");
    }
    // A committed claim is consumed even if dispatch, the response or certification is uncertain.
    const result = await count(body, { maxRetries: 0, timeout: receipt.expiresAtMs - observedAt,
      fetchOptions: { redirect: "error" } });
    if (result.object !== "response.input_tokens" || !Number.isSafeInteger(result.input_tokens) ||
        result.input_tokens <= 0 || now() >= receipt.expiresAtMs) {
      throw new Error("CREATOR_RESPONSES_COUNT_INVALID_OR_EXPIRED");
    }
    const tokens = result.input_tokens;
    if (await ledger.certify({ ...admission, countAttemptId: receipt.countAttemptId, tokens }) !== true ||
        now() >= receipt.expiresAtMs) throw new Error("CREATOR_RESPONSES_COUNT_CERTIFICATION_UNCONFIRMED");
    return Object.freeze({ ...receipt, model, requestSha256, countRequestSha256, apiProfile, tokens });
  };
}
