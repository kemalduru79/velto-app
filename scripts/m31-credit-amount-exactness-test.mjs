import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const { CreditEngine } = await import(pathToFileURL(process.env.VELTO_CREDIT_ENGINE).href);
const calls = [];
const credit = new CreditEngine({
  reserve(value) { calls.push(["reserve", value.credits]); return Promise.resolve({}); },
  settle(value) { calls.push(["settle", value.finalCredits]); return Promise.resolve({}); },
});
const reserve = credits => credit.reserve({ userId: "owner", operationType: "image", idempotencyKey: "one", credits });
const settle = finalCredits => credit.settle({ userId: "owner", reservationId: "reservation-one", finalCredits });
const rejects = error => error?.code === "INVALID_INPUT";

for (const [name, invoke] of [["reserve", reserve], ["settle", settle]]) {
  test(name + " rejects values that cannot preserve an exact integer hold or charge", () => {
    const n = calls.length;
    for (const value of [2 ** 53, 1e30, Infinity, NaN, 1.5, 0, -1]) {
      assert.throws(() => invoke(value), rejects);
    }
    assert.equal(calls.length, n, "invalid amount reached the repository");
  });
  test(name + " preserves ordinary positive credit amounts", async () => {
    const n = calls.length;
    await invoke(12);
    assert.deepEqual(calls.slice(n), [[name, 12]]);
  });
}
