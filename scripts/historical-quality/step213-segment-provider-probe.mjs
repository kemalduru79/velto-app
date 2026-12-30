import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import * as script from '../../lib/creator/creatorScript.ts';
import {CREATOR_SCRIPT_BUILD_REPAIR_PROVIDER_POLICY_VERSION} from '../../lib/creator/creatorScriptBuildRepairProviderPolicy.ts';
import {createCreatorScriptBuildReplacementCandidateInput} from '../../lib/creator/creatorScriptBuildScriptRepairCoordinator.ts';
import {repair,replay} from './step213-segments.mjs';
const path='./lib/creator/creatorScriptBuildProviders.server.ts';
const doc=ts.createSourceFile(path,fs.readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const required=['SCRIPT_MODEL','operationIdentity','repairSchema','replacementLengthInstructions','executeCreatorScriptBuildScriptRepairProvider'];
const nodes=new Map();
for(const n of doc.statements){
 if(ts.isFunctionDeclaration(n)&&n.name&&required.includes(n.name.text))nodes.set(n.name.text,n.getText(doc));
 if(ts.isVariableStatement(n))for(const d of n.declarationList.declarations)if(ts.isIdentifier(d.name)&&required.includes(d.name.text))nodes.set(d.name.text,n.getText(doc));
}
assert.equal(nodes.size,required.length);
const joined=required.map(k=>nodes.get(k).replace(/^export\s+/u,'')).join('\n')+'\nreturn executeCreatorScriptBuildScriptRepairProvider;';
const transpiled=ts.transpileModule(joined,{compilerOptions:{module:ts.ModuleKind.None,target:ts.ScriptTarget.ES2022}}).outputText;
const bindings={createHash,...script,CREATOR_SCRIPT_BUILD_REPAIR_PROVIDER_POLICY_VERSION,runOpenAIJson:()=>{throw Error('UNEXPECTED_REAL_PROVIDER')}};
const run=new Function(...Object.keys(bindings),transpiled)(...Object.values(bindings));
const target=repair.expansionTargets[0];
const input=repair;
const scope=replay.sectionEvidenceAuthorities.find(a=>a.sectionId===target.sectionId);
let count=0;
await run({value:input,ownerId:'synthetic-owner',projectId:'synthetic-project',runJson:async req=>{
 count++;assert.deepEqual(req.user.permittedClaimIds,[...scope.claimIds].sort());
 assert.equal(req.user.authorityContext.sectionEvidenceAuthorities.length,1);
 assert.deepEqual(req.user.authorityContext.sectionEvidenceAuthorities[0],scope);
 assert.equal(Object.hasOwn(req.user.authorityContext.currentScriptAuthority,'grounding'),false);
 const items=req.schema.properties.additions.items;
 assert.deepEqual(items.required,['sectionId','placementAnchorId','segments']);
 assert.equal(items.properties.segments.maxItems,12);
 const claimSchema=items.properties.segments.items.properties.claimIds;
 assert.deepEqual(claimSchema.items.enum,[...scope.claimIds]);
 return {};
}});
assert.equal(count,1);
console.log('ACTUAL_R4_SEGMENT_PROVIDER_AST_SCOPED_SCHEMA_PASS; NO_REAL_PROVIDER');
