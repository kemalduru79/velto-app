/**
 * Convert the canonical decimal representation of a finite JS number to
 * integer micro-USD. Do not multiply in binary floating point before
 * rounding: that can cross an integer boundary in the unsafe direction.
 * This does not recover precision lost by an upstream number calculation.
 */
export function roundBetaUsdToMicroUsd(
  value: number | null,
  rounding: "up" | "down",
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 ||
      (rounding !== "up" && rounding !== "down")) {
    return null;
  }
  if (value === 0) return 0;

  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(value.toString());
  if (!match) return null;
  const fraction = match[2] ?? "";
  const digits = match[1] + fraction;
  const shift = 6 + Number(match[3] ?? "0") - fraction.length;
  const cut = digits.length + shift;

  // The exponent of a finite JS number is bounded. Reject an oversized
  // integer before converting it back to a JS number.
  const whole = shift >= 0
    ? digits + "0".repeat(shift)
    : digits.slice(0, Math.max(0, cut)) || "0";
  const discarded = shift < 0 ? digits.slice(Math.max(0, cut)) : "";
  const truncated = Number(whole);
  if (!Number.isSafeInteger(truncated)) return null;
  const increment = rounding === "up" && /[1-9]/.test(discarded) ? 1 : 0;
  const rounded = truncated + increment;
  return Number.isSafeInteger(rounded) ? rounded : null;
}
