import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import ts from "typescript";
import { execFileSync } from "node:child_process";
import { CANONICAL_REPLACEMENT_MIGRATION, verifyCanonicalReplacementMigrationInventory } from "./quality/p0-workspace-scope.mjs";

const STARTING_HEAD = "f8030a723ba13cfb488db1ddbf3e577ae92ef3ee";
const read = (file) => fs.readFileSync(file, "utf8");
const changedFiles = execFileSync("git", ["diff", "--name-only", STARTING_HEAD], { encoding: "utf8" })
  .trim().split("\n").filter(Boolean);
const approvedAzureReadinessArtifacts = new Set([
  "docs/STAGE-0.11E-AZURE-READINESS-GATE.md",
  "scripts/stage-0-11e-azure-readiness-gate-test.mjs",
]);
const isUnapprovedAzureArtifact = (file) =>
  /azure|terraform|bicep/i.test(file) &&
  !approvedAzureReadinessArtifacts.has(file);
const status = read("docs/STAGE-0.9-STATUS.md");
const lifecycle = read("docs/STAGE-0.9-DATA-LIFECYCLE.md");
const closure = read("docs/STAGE-0.9-CLOSURE.md");
const policy = read("lib/legal/policy.ts");
const signup = read("app/signup/page.tsx");
const authTypes = read("lib/auth/types.ts");
const authAdapter = read("lib/auth/supabaseAuthAdapter.ts");
const config = read("next.config.ts");
const shareRoute = read("app/api/share-project/route.ts");
const repositoryTypes = read("lib/persistence/projects/types.ts");
const repository = read("lib/persistence/projects/supabaseProjectRepository.ts");
const publicRoute = read("app/api/public-project/[shareId]/route.ts");
const projection = read("lib/security/publicStoryverseProjection.ts");

assert.match(status, /0\.9A Broad Security \/ Consent \/ Legal \/ Lifecycle Baseline: \*\*CLOSED \/ PASS\*\*/);
assert.match(status, /0\.9B High-Risk Identity & Data Lifecycle Decision Gate: \*\*CLOSED \/ PASS\*\*/);

assert.ok(status.includes("- 0.9C Closure: **CLOSED / PASS**"));
assert.ok(status.includes("- Stage 0.9 overall: **CLOSED / PASS**"));
assert.ok(closure.includes("Stage 0.9 is **CLOSED / PASS**"));
assert.ok(closure.includes("b6002f360a8e9741b6e450395ea44a80e759fc02"));
assert.ok(closure.includes("32525477396"));
assert.ok(closure.includes("04c2ccc7df2a4645f39c73018bb759b9f9849573"));
assert.ok(closure.includes("32526589498"));
assert.ok(closure.includes("external/public beta readiness"));
assert.ok(closure.includes("adult account holder aged 18+"));
assert.ok(closure.includes("Stage 0.7 media lifecycle remains authoritative"));

assert.ok(fs.existsSync("app/terms/page.tsx"));
assert.ok(fs.existsSync("app/privacy/page.tsx"));
assert.match(policy, /TERMS_VERSION\s*=\s*"[^"]+"/);
assert.match(policy, /PRIVACY_VERSION\s*=\s*"[^"]+"/);
assert.match(signup, /href={`\/terms\?lang=\$\{language\}`}/);
assert.match(signup, /href={`\/privacy\?lang=\$\{language\}`}/);
assert.match(signup, /if \(!termsAccepted\)/);
assert.match(signup, /type="checkbox"/);
for (const marker of ["acceptedTermsAt", "acceptedPrivacyAt", "termsVersion", "privacyVersion", "policyLocale"]) {
  assert.ok(authTypes.includes(marker) && signup.includes(marker), `signup contract missing ${marker}`);
}
for (const marker of ["accepted_terms_at", "accepted_privacy_at", "terms_version", "privacy_version", "policy_locale"]) {
  assert.ok(authAdapter.includes(marker), `user metadata missing ${marker}`);
}
assert.match(status, /not\*\* treated as the final authoritative immutable legal consent ledger/i);
const reviewedPost09MigrationFiles = [
  "supabase/migrations/20260822100000_stage_0_10b_creator_economics.sql",
  "supabase/migrations/20260822150000_stage_0_10c_pexels_safe_stock.sql",
  "supabase/migrations/20260822170000_stage_0_10d_stock_import_claims.sql",
  "supabase/migrations/20260822200000_stage_0_10f_usage_indexes.sql",
  "supabase/migrations/20260930193000_stage_0_18a6j_creator_production_history.sql",
  "supabase/migrations/20261002175339_stage_0_19e1_creator_script_build_foundation.sql",
  "supabase/migrations/20261003133000_stage_0_19e4_creator_script_build_persistence.sql",
  "supabase/migrations/20261004202522_stage_0_19f_d3_script_persistence_revision_authority.sql",
  "supabase/migrations/20261016073805_stage_1a_final_video_recovery_atomic_install.sql",
  "supabase/migrations/20261016150000_stage_2a_durable_creator_final_exports.sql",
  "supabase/migrations/20261017170333_stage_2_acceptance_final_export_pre_render_recovery.sql",
  "supabase/migrations/20261017190000_stage_2_historical_final_export_generations.sql",
];

const changedMigrations = changedFiles.filter(
  (file) =>
    file.startsWith("supabase/migrations/") ||
    file.startsWith("prisma/migrations/"),
);
const historicalMigrationChanges = changedMigrations.includes(CANONICAL_REPLACEMENT_MIGRATION)
  ? verifyCanonicalReplacementMigrationInventory(changedMigrations)
  : changedMigrations;
assert.deepEqual(
  historicalMigrationChanges,
  reviewedPost09MigrationFiles.filter((file) => changedFiles.includes(file)),
);
assert.match(config, /X-Content-Type-Options[\s\S]*nosniff/);
assert.match(config, /Referrer-Policy[\s\S]*strict-origin-when-cross-origin/);
assert.match(config, /Permissions-Policy/);
assert.doesNotMatch(config, /Content-Security-Policy/i);
assert.match(shareRoute, /export async function DELETE/);
assert.ok(shareRoute.indexOf("authenticateRequest(req)", shareRoute.indexOf("export async function DELETE")) >= 0);
assert.match(repositoryTypes, /unpublishForOwner/);
assert.match(repository, /unpublishForOwner[\s\S]*owner_user_id[\s\S]*flow_type[\s\S]*storyverse[\s\S]*is_public: false/);
assert.match(shareRoute, /result\.status === "forbidden"/);
assert.match(shareRoute, /result\.status === "unsupported_flow"/);
assert.match(publicRoute, /getPublicByShareId/);
assert.match(repository, /\.eq\("is_public", true\)/);
for (const marker of ["PUBLIC_STORYVERSE_LIMITS", "mapPublicStoryverseEpisode", "maxSerializedDtoBytes", "safeMediaUrl"]) {
  assert.ok(projection.includes(marker), `bounded projection missing ${marker}`);
}

assert.match(status, /Automated account-wide deletion is \*\*not implemented in Stage 0\*\*/);
assert.match(status, /external\/public beta readiness blocker/);
assert.match(status, /does \*\*not\*\* provide independent child accounts/);
assert.match(status, /adult account holder aged \*\*18\+\*\*/);
assert.match(status, /Technical age verification and child\/guardian identity persistence are not\s+implemented/);
assert.match(status, /Before external\/public Storyverse release/);
assert.match(lifecycle, /adult account holder aged 18\+/);
assert.match(lifecycle, /Storyverse does not provide independent child accounts/);
assert.match(lifecycle, /external\/public Storyverse release requires a separate legal\/product gate/);
assert.match(lifecycle, /Trash is a recoverable logical state, still consumes storage/);
assert.match(lifecycle, /Automated account-wide deletion is not implemented in Stage 0/);
assert.match(status, /Storyverse child \/ guardian consent/);
assert.equal(changedFiles.some(isUnapprovedAzureArtifact), false);
assert.equal(isUnapprovedAzureArtifact("docs/STAGE-0.11E-AZURE-READINESS-GATE.md"), false);
assert.equal(isUnapprovedAzureArtifact("scripts/stage-0-11e-azure-readiness-gate-test.mjs"), false);
assert.equal(isUnapprovedAzureArtifact("infra/azure/container-app.ts"), true);
assert.equal(isUnapprovedAzureArtifact("infra/terraform/main.tf"), true);
assert.equal(isUnapprovedAzureArtifact("infra/main.bicep"), true);
assert.equal(isUnapprovedAzureArtifact("config/azure-runtime.json"), true);
const basePackage = JSON.parse(
  execFileSync(
    "git",
    ["show", `${STARTING_HEAD}:package.json`],
    { encoding: "utf8" },
  ),
);
const currentPackage = JSON.parse(read("package.json"));

assert.deepEqual(
  currentPackage.dependencies,
  {
    ...basePackage.dependencies,
    geist: "1.7.2",
    parse5: "7.3.0",
    next: "16.4.6",
  },
  "only reviewed Geist, the pinned HTML parser and patched Next.js runtime dependencies may extend the Stage 0.9 baseline",
);

assert.deepEqual(
  currentPackage.devDependencies,
  { ...basePackage.devDependencies, "eslint-config-next": "16.4.6" },
  "only the reviewed patched Next.js ESLint configuration may extend the Stage 0.9 dev dependency baseline",
);

assert.equal(
  changedFiles.includes("package.json"),
  true,
  "reviewed dependency extension must remain explicit",
);

assert.equal(
  changedFiles.includes("package-lock.json"),
  true,
  "lockfile must track the reviewed dependency extension",
);

const reviewedProviderPrefixes = [
  "lib/providers/stock/",
  "lib/providers/music/",
  "lib/providers/research/",
];
// Exact Step 201 provider lint remediation. A protected provider path remains
// rejected unless the original and reviewed type-only candidate emit identical
// JavaScript under the locked compiler; arbitrary future changes still fail.
const reviewedProviderTypeOnly = Object.freeze({
  path: "lib/providers/image/openAIImageAdapter.ts",
  baselineSha256: "7bb74a13ffa4146448c9619049b4480baaf2bc1194f00d755a5736cd426ff1bd",
  candidateSha256: "22c1bad2eaed5e4cb2e43b64f6675276495a7962a78309f163f417af51ce2b1d",
  emittedSha256: "8ad779fa2810b39f57000a5b572e5df2368cdddfc152e07b2e400ae365fbeba6",
  compilerVersion: "5.9.3",
});
const sourceSha256 = (value) => createHash("sha256").update(value).digest("hex");
function reviewedProviderTypeOnlyMatches(file) {
  if (file !== reviewedProviderTypeOnly.path || ts.version !== reviewedProviderTypeOnly.compilerVersion) return false;
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    const baseline = execFileSync("git", ["show", `${STARTING_HEAD}:${file}`]);
    const current = fs.readFileSync(file);
    const indexed = execFileSync("git", ["show", `:${file}`]);
    if (sourceSha256(baseline) !== reviewedProviderTypeOnly.baselineSha256 ||
        sourceSha256(current) !== reviewedProviderTypeOnly.candidateSha256 ||
        !current.equals(indexed)) return false;
    const emit = (bytes) => ts.transpileModule(bytes.toString("utf8"), {
      fileName: file,
      compilerOptions: {
        target: ts.ScriptTarget.ES2017,
        module: ts.ModuleKind.ESNext,
        isolatedModules: true,
        esModuleInterop: true,
      },
      reportDiagnostics: true,
    });
    const oldEmit = emit(baseline);
    const newEmit = emit(current);
    const hasErrors = (result) => (result.diagnostics || []).some((item) => item.category === ts.DiagnosticCategory.Error);
    return !hasErrors(oldEmit) && !hasErrors(newEmit) &&
      oldEmit.outputText === newEmit.outputText &&
      sourceSha256(oldEmit.outputText) === reviewedProviderTypeOnly.emittedSha256;
  } catch { return false; }
}
const reviewedCreditFiles = new Set([
  "lib/credits/creatorAccountingAdmission.ts",
  "lib/credits/serverMetering.ts",
]);
// The separately hosted financial-boundary review admitted these exact bytes.
const reviewedCreditBoundaryHashes = new Map([
  ["lib/credits/engine.ts", "6f84c9ed24cfb8f2725c0bc39ca92c9abfe3ee00aedfd5511e9678814b4ddf3d"],
  ["lib/credits/supabaseCreditRepository.ts", "d2f09c538c84eae3409e73bcc9590d3fd3311a55cbbd610930bf24e6d0e6923f"],
]);
for (const prefix of ["lib/providers/", "lib/credits/", "lib/queue/", "worker/"]) {
  const drifted = changedFiles.some((file) => {
    if (!file.startsWith(prefix)) return false;
    if (prefix === "lib/providers/") {
      return !reviewedProviderPrefixes.some((allowedPrefix) => file.startsWith(allowedPrefix)) &&
        !reviewedProviderTypeOnlyMatches(file);
    }
    if (prefix === "lib/credits/") {
      if (reviewedCreditFiles.has(file)) return false;
      const approvedHash = reviewedCreditBoundaryHashes.get(file);
      if (!approvedHash || !fs.lstatSync(file).isFile()) return true;
      const currentHash = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      const indexedBytes = execFileSync("git", ["show", `:${file}`]);
      const indexedHash = createHash("sha256").update(indexedBytes).digest("hex");
      return currentHash !== approvedHash || indexedHash !== approvedHash;
    }
    return true;
  });
  assert.equal(drifted, false, `${prefix} behavior drifted`);
}

console.log("STAGE_0_9A_SECURITY_CONSENT_BASELINE=PASS");
console.log("STAGE_0_9_CLOSURE=PASS");
