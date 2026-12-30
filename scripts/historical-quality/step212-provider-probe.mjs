import fs from 'node:fs';
import {admitted} from './step212-preview.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import * as creatorScript from '../../lib/creator/creatorScript.ts';
const path='./lib/creator/creatorScriptBuildProviders.server.ts';
const raw=fs.readFileSync(path,'utf8');
const doc=ts.createSourceFile(path,raw,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const required=['SCRIPT_MODEL','operationIdentity','generationSchema','generationSectionSchema','GENERATION_SYSTEM','SECTION_NATIVE_GENERATION_SYSTEM','executeCreatorScriptBuildScriptGenerationProvider'];
const nodes=new Map();
for(const n of doc.statements){
 if(ts.isFunctionDeclaration(n)&&n.name&&required.includes(n.name.text))nodes.set(n.name.text,n.getText(doc));
 if(ts.isVariableStatement(n))for(const d of n.declarationList.declarations)if(ts.isIdentifier(d.name)&&required.includes(d.name.text))nodes.set(d.name.text,n.getText(doc));
}
assert.equal(nodes.size,required.length);
const joined=required.map(k=>nodes.get(k).replace(/^export\s+/u,'')).join('\n')+'\nreturn executeCreatorScriptBuildScriptGenerationProvider;';
const transpiled=ts.transpileModule(joined,{compilerOptions:{module:ts.ModuleKind.None,target:ts.ScriptTarget.ES2022}}).outputText;
const bindings={createHash,...creatorScript,runOpenAIJson:()=>{throw new Error('UNEXPECTED_REAL_PROVIDER')}};
const actualProvider=new Function(...Object.keys(bindings),transpiled)(...Object.values(bindings));

const calls=[];
const result=await actualProvider({ownerId:'synthetic-owner',projectId:'synthetic-project',value:admitted,runJson:async(input)=>{
 const i=calls.length;const expected=admitted.sectionEvidenceAuthorities[i];
 assert.equal(input.user.activeSection.id,expected.sectionId);
 assert.deepEqual(input.user.generationAuthority.permittedClaimIds,expected.claimIds);
 assert.equal(Object.hasOwn(input.user.generationAuthority,'editorialContext'),false);
 assert.equal(Object.hasOwn(input.user.generationAuthority,'sectionEvidenceAuthorities'),false);
 assert.deepEqual(input.user.activeSectionClaimAuthority.evidenceIds,expected.evidenceIds);
 assert.deepEqual(input.user.activeSectionEvidenceSelection,expected.selection);
 const itemSchema=input.schema.properties.claimIds;
 if(expected.claimIds.length)assert.deepEqual(itemSchema.items.enum,expected.claimIds);else assert.equal(itemSchema.maxItems,0);
 calls.push(input.logicalOperationId);
 return {heading:'Synthetic heading '+i,text:Array.from({length:admitted.sectionPlan[i].targetWords},(_,j)=>'section'+i+'word'+j).join(' '),claimIds:[...expected.claimIds]};
}});
assert.equal(calls.length,admitted.sectionPlan.length);assert.equal(new Set(calls).size,calls.length);
assert.equal(result.sections.length,admitted.sectionPlan.length);
await assert.rejects(actualProvider({ownerId:'synthetic-owner',projectId:'synthetic-project',value:{...admitted,sectionEvidenceAuthorities:[]},runJson:async()=>{throw Error('UNEXPECTED_DISPATCH')}}),/SECTION_EVIDENCE_AUTHORITY_MISSING/);
console.log('ACTUAL_PROVIDER_AST_SCOPED_REQUEST_6_OF_6_PASS; NO_REAL_PROVIDER');
export {actualProvider,result};
