import assert from "node:assert/strict";
import fs from "node:fs";

const workflowPath = ".github/workflows/ci.yml";
assert.ok(fs.existsSync(workflowPath), `${workflowPath} must exist`);
const workflow = fs.readFileSync(workflowPath, "utf8");
const lintGate = fs.readFileSync("scripts/stage-0-8a-changed-lint.mjs", "utf8");

assert.match(workflow, /actions\/checkout@v6/);
assert.match(workflow, /actions\/setup-node@v6/);
assert.match(workflow, /node-version:\s*(?:["']?22["']?)/);
assert.match(workflow, /run:\s*npm ci/);
assert.match(workflow, /run:\s*npm run typecheck/);
assert.match(workflow, /run:\s*npm run lint:changed/);
assert.match(workflow, /run:\s*npm run test:ci-critical/);
assert.match(workflow, /run:\s*npm run build/);
assert.match(workflow, /persist-credentials:\s*false/);
assert.match(workflow, /^permissions:\n\s+contents:\s+read\s*$/m);
assert.doesNotMatch(workflow, /^\s*\w[\w-]*:\s*write\s*$/m);

// NO_NEW_LINT_DEBT must inspect changed lines rather than reclassifying legacy
// whole-file debt when a large existing source file is touched.
assert.match(lintGate, /--unified=0/);
assert.match(lintGate, /"--format", "json"/);
assert.match(lintGate, /overlapsChangedLine/);
assert.match(lintGate, /message\.fatal/);
assert.match(lintGate, /PRE_0_8A_BASELINE/);
assert.match(lintGate, /704bc5fa449269244f717a3967dcbcb54f1bb42f/);
assert.doesNotMatch(lintGate, /eslint\.js", "--", \.\.\.targets/);

const forbiddenSecrets = [
  "SUPABASE_SERVICE_ROLE_KEY", "RUNWAY_API_KEY", "VEO_API_KEY", "OPENAI_API_KEY",
  "ELEVENLABS_API_KEY", "EPIDEMIC_API_KEY", "EPIDEMIC_SOUND_API_KEY",
];
for (const name of forbiddenSecrets) assert.ok(!workflow.includes(name), `${name} must not be referenced`);

assert.doesNotMatch(workflow, /azure\/(?:login|webapps-deploy|container-apps-deploy-action)|az\s+(?:deployment|webapp|containerapp)/i);
assert.doesNotMatch(workflow, /\bvercel\s+(?:deploy|--prod)|vercel\/.*action/i);
assert.doesNotMatch(workflow, /\brailway\s+(?:up|deploy)|railwayapp/i);
assert.doesNotMatch(workflow, /supabase\s+(?:db\s+(?:push|reset)|migration\s+(?:repair|up)|functions\s+deploy)/i);
assert.doesNotMatch(workflow, /(?:runway|veo|elevenlabs|epidemic|openai).*(?:generate|synthesi[sz]e|create)/i);
assert.doesNotMatch(workflow, /curl\b[^\n|]*\|\s*(?:ba)?sh/i);

console.log("STAGE_0_8A_CI_CONTRACT=PASS");

// PR45: Dedicated scientific acceptance must remain visible and fail closed.
const scientificWorkflowPath = ".github/workflows/scientific-ci.yml";
assert.ok(fs.existsSync(scientificWorkflowPath),"Scientific workflow must exist");
const scientificWorkflow=fs.readFileSync(scientificWorkflowPath,"utf8");
const criticalSuite=fs.readFileSync("scripts/stage-0-8a-critical-regression.mjs","utf8");
const pkg=JSON.parse(fs.readFileSync("package.json","utf8"));
assert.match(workflow,/run:\s*npm run test:ci-critical/);
assert.match(scientificWorkflow,/SCIENTIFIC_CI_EXPECTED_MODE: DISABLED/);
assert.match(scientificWorkflow,/assert\.equal\(SCIENTIFIC_RUNTIME_BETA_MODE, process\.env\.SCIENTIFIC_CI_EXPECTED_MODE\)/);
assert.match(scientificWorkflow,/DISABLED\) node --experimental-strip-types scripts\/scientific-runtime-v2-contracts-test\.mjs ;;/);
assert.match(scientificWorkflow,/ENABLED\)\s+npm run test:ci-scientific\s+;;/);
assert.match(scientificWorkflow,/runs-on:\s*ubuntu-latest/);
assert.match(scientificWorkflow,/workflow_dispatch:/);
assert.match(scientificWorkflow,/push:/);
assert.match(scientificWorkflow,/pull_request:/);
assert.match(pkg.scripts["test:ci-scientific"],/stage-5e1g-b-scientific-computing-test\.mjs/);
assert.doesNotMatch(criticalSuite,/["']scripts\/stage-5e1g-b-scientific-computing-test\.mjs["']/);
assert.doesNotMatch(scientificWorkflow,/continue-on-error|\|\|\s*true|\bexit\s+0\b/);
assert.doesNotMatch(workflow,/continue-on-error|\|\|\s*true/);

// The integrated workflow stays offline and retains all existing security gates.
assert.match(pkg.scripts["test:creator-integrated-workflow"],/creator-integrated-workflow-test\.mjs/);
assert.match(criticalSuite,/"scripts\/creator-integrated-workflow-test\.mjs"/);
assert.match(pkg.scripts["test:creator-duration-scenes"],/creator-duration-scene-contract-test\.mjs/);
assert.match(criticalSuite,/"scripts\/creator-duration-scene-contract-test\.mjs"/);
