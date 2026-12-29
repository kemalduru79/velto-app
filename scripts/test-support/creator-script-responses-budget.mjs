import { CREATOR_OPENAI_RESPONSES_PRICE_VERSION } from "../../lib/economics/pricingCatalog.ts";

import { createCreatorInputCountingRequest, creatorResponsesSha256 } from "../../lib/creator/creatorScriptBuildInputCertification.ts";

export const TEST_OUTPUT_TOKENS = 12_000;
export const MINI = "gpt-4.1-mini-2025-04-14";
export const SOL = "gpt-6.1-sol";
export const LUNA = "gpt-6-luna";

export function responseFixture(body, value, overrides = {}) {
  return {
    id: "resp_offline",
    model: body.model,
    service_tier: "default",
    status: "completed",
    output: [{ type: "message", status: "completed", role: "assistant",
      content: [{ type: "output_text", text: JSON.stringify(value) }] }],
    usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 } },
    ...overrides,
  };
}

export function budgetFixture({ ownerId, projectId, buildId = "test-build", limits, ceiling = Infinity, certify, failReconcile }) {
  const ledger = new Map();
  const budget = {
    ownerId, projectId, buildId, tariff: CREATOR_OPENAI_RESPONSES_PRICE_VERSION,
    operationLimits: limits,
    async certifyInputUpperBound(input) {
      const now = Date.now();
      const certificate = {
        countAttemptId: "offline-count:" + input.logicalOperationId,
        model: input.model, apiProfile: input.apiProfile, requestSha256: input.requestSha256,
        countRequestSha256: creatorResponsesSha256(JSON.stringify(createCreatorInputCountingRequest(input))),
        tokens: 20, issuedAtMs: now, expiresAtMs: now + 60_000,
      };
      const override = certify ? await certify(input) : {};
      return override === null ? null : { ...certificate, ...override };
    },
    async reserve(request) {
      const committed = [...ledger.values()].reduce((total, record) =>
        total + (record.settlement?.state === "settled" ? record.settlement.billedMicroUsd : record.reservedMicroUsd), 0);
      if (ledger.has(request.attemptKey) || committed + request.reservedMicroUsd > ceiling) return null;
      const reservationId = request.attemptKey;
      ledger.set(request.attemptKey, { ...request, reservationId });
      return { reservationId, attemptKey: request.attemptKey, dispatchBeforeMs: Date.now() + 60_000 };
    },
    async reconcile(settlement) {
      if (failReconcile) throw new Error("SIMULATED_SETTLEMENT_FAILURE");
      const record = ledger.get(settlement.attemptKey);
      if (!record || record.reservationId !== settlement.reservationId || record.settlement) throw new Error("INVALID_MOCK_RESERVATION");
      record.settlement = settlement;
    },
  };
  return { ledger, budget };
}
