import { roundBetaUsdToMicroUsd } from "../economics/betaMicroUsd.ts";
import type { ResearchSearchProvider } from "../providers/research/types.ts";
import { buildExaSearchRequest } from "../providers/research/exaRequest.ts";
import { creatorResponsesSha256 } from "./creatorScriptBuildInputCertification.ts";
import { CreatorScriptBuildBudgetError, type CreatorPaidAttempt, type CreatorPaidLedger, type CreatorPaidSettlement } from "./creatorScriptBuildOpenAIBudget.ts";

export const CREATOR_EXA_SEARCH_TARIFF = "exa-auto-highlights-standard-2026-12-12-v1";
// Auto Search covers ten results. Include the maximum published standalone
// highlight price for all ten pages even when bundled with search.
export const CREATOR_EXA_SEARCH_MAX_MICRO_USD = 7_000 + 10 * 1_000;

export type CreatorExaBudget = CreatorPaidLedger & Readonly<{
  ownerId: string;
  projectId: string;
  buildId: string;
  tariff: typeof CREATOR_EXA_SEARCH_TARIFF;
}>;

export function createBudgetedCreatorExaProvider(
  provider: ResearchSearchProvider,
  budget: CreatorExaBudget,
  operationType: "creator_script_build_research" | "creator_script_build_primary_acquisition",
  planIdentity: string,
): ResearchSearchProvider {
  let lane = 0;
  const blocked = (reason: string, uncertain = false): never => {
    throw new CreatorScriptBuildBudgetError(`CREATOR_SCRIPT_BUILD_EXA_${reason}`, uncertain);
  };
  return {
    async search(input) {
      const body = buildExaSearchRequest(input);
      if (budget.tariff !== CREATOR_EXA_SEARCH_TARIFF || body.type !== "auto" ||
          body.numResults > 10 || body.contents.highlights !== true) {
        return blocked("TARIFF_UNVERIFIED");
      }
      const { buildId, ownerId, projectId } = budget;
      const logicalOperationId = `${planIdentity}:lane:${++lane}`;
      const attemptKey = "creator-script-build:exa:" +
        creatorResponsesSha256(JSON.stringify([ownerId, projectId, buildId, logicalOperationId, 1]));
      const attempt: CreatorPaidAttempt = {
        ownerId, projectId, buildId, logicalOperationId, operationType, attemptKey,
        provider: "exa", model: "auto", pricingVersion: budget.tariff,
        requestSha256: creatorResponsesSha256(JSON.stringify(body)), reservedMicroUsd: CREATOR_EXA_SEARCH_MAX_MICRO_USD,
      };
      const receipt = await budget.reserve(attempt).catch(() => blocked("RESERVATION_UNCONFIRMED", true));
      if (!receipt) return blocked("BUDGET_RESERVATION_DENIED");
      if (receipt.attemptKey !== attemptKey || !receipt.reservationId || !Number.isSafeInteger(receipt.dispatchBeforeMs)) {
        return blocked("RESERVATION_UNCONFIRMED", true);
      }
      const reconcile = (settlement: CreatorPaidSettlement) =>
        budget.reconcile({ ...attempt, ...settlement, reservationId: receipt.reservationId })
          .catch(() => blocked("RECONCILIATION_UNCONFIRMED", true));
      if (Date.now() >= receipt.dispatchBeforeMs) {
        await reconcile({ state: "unresolved", providerRequestId: null, reason: "CERTIFICATE_EXPIRED_BEFORE_SEND" });
        return blocked("AUTHORIZATION_EXPIRED_AFTER_RESERVATION", true);
      }
      let result;
      try {
        result = await provider.search(input);
      } catch {
        await reconcile({ state: "unresolved", providerRequestId: null, reason: "DISPATCH_OUTCOME_UNKNOWN" });
        return blocked("DISPATCH_UNRESOLVED", true);
      }
      const amount = result.providerCostUsd;
      const providerRequestId = result.providerRequestId;
      const billedMicroUsd = roundBetaUsdToMicroUsd(amount, "up");
      if (amount === null || billedMicroUsd === null ||
          billedMicroUsd > CREATOR_EXA_SEARCH_MAX_MICRO_USD || !providerRequestId) {
        await reconcile({ state: "unresolved", providerRequestId, reason: "USAGE_OR_TARIFF_UNVERIFIED" });
        return blocked("USAGE_UNRESOLVED", true);
      }
      await reconcile({
        state: "settled", providerRequestId, billedMicroUsd,
        cost: {
          costStatus: "exact", providerCostUsd: amount, currency: "USD",
          pricingVersion: budget.tariff, pricingAsOf: "2026-12-12", components: { search: amount },
        },
      });
      return result;
    },
  };
}
