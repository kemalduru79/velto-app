import assert from "node:assert/strict";
import fs from "node:fs";

const provider = fs.readFileSync(
  new URL("../lib/creator/creatorScriptBuildProviders.server.ts", import.meta.url),
  "utf8",
);

const budget = fs.readFileSync(
  new URL("../lib/creator/creatorScriptBuildOpenAIBudget.ts", import.meta.url),
  "utf8",
);

assert.match(
  budget,
  /resolveModel\(input\.model \|\| budget\.editorialModel \|\| process\.env\.OPENAI_MODEL \|\| "gpt-4\.1-mini"\)/u,
);
assert.match(
  provider,
  /const SCRIPT_MODEL = \(\) =>\s*process\.env\.OPENAI_SCRIPT_MODEL \|\| "gpt-6\.1-sol"/u,
);
assert.match(
  budget,
  /"gpt-4\.1-mini-2025-04-14"/u,
);
assert.match(
  budget,
  /!profile.reasoning && input.temperature !== undefined \? \{ temperature: input.temperature \}/u,
);
assert.match(
  budget,
  /model === "gpt-6-luna" \? "low" : input.reasoningEffort/u,
);

const generation = provider.slice(
  provider.indexOf("export async function executeCreatorScriptBuildScriptGenerationProvider"),
  provider.indexOf("function repairSchema"),
);
assert.ok(
  (generation.match(/model: SCRIPT_MODEL\(\)/g) || []).length >= 2,
  "both generation paths must use SCRIPT_MODEL",
);
assert.ok(
  (generation.match(/reasoningEffort: "medium"/g) || []).length >= 2,
  "both generation paths must use medium reasoning",
);
assert.doesNotMatch(
  generation,
  /temperature: 0\.3/u,
  "Sol generation must not send temperature while reasoning is enabled",
);

const repair = provider.slice(
  provider.indexOf("export async function executeCreatorScriptBuildScriptRepairProvider"),
  provider.indexOf("export function createCreatorScriptBuildProviderExecutors"),
);
assert.match(repair, /model: SCRIPT_MODEL\(\)/u);
assert.match(repair, /reasoningEffort: "medium"/u);
assert.doesNotMatch(
  repair,
  /temperature: 0\.1/u,
  "Sol repair must not send temperature while reasoning is enabled",
);

const editorial = provider.slice(
  provider.indexOf("export async function executeCreatorScriptBuildEditorialProposalProvider"),
  provider.indexOf("function generationSchema"),
);
assert.doesNotMatch(
  editorial,
  /model: SCRIPT_MODEL\(\)/u,
  "editorial/authority baseline must remain on OPENAI_MODEL",
);

console.log("stage-0-19f-f2-script-model-upgrade-test: PASS");
