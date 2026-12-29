/** Invitation-only beta release candidate: scientific execution is unconditionally OFF.
 * No environment variable, profile, caller flag or request can grant execution.
 * Scientific qualification remains a separate release decision on the preserved source.
 * This gate is not a claim of deployed artifact isolation or runtime qualification.
 */
export const SCIENTIFIC_RUNTIME_BETA_MODE = "DISABLED" as const;
export function assertScientificRuntimeExecutionAllowed(): void {
  throw new Error("SCIENTIFIC_RUNTIME_DISABLED_FOR_BETA");
}
