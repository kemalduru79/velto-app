// All inputs originate in the immutable build snapshot and admitted editorial evidence.
import type {CreatorScriptBuildSnapshot} from "./creatorScriptBuild.ts";
import type {CreatorScriptSectionBudget} from "./creatorScript.ts";
import type {ScriptPlannerEditorialContext} from "../research/scriptPlannerEditorialContext.ts";
import type {CreatorScriptSectionClaimRouting} from "../research/creatorLongFormEvidenceReadiness.ts";
import {createCreatorLongFormEvidenceReadiness,createCreatorLongFormEvidenceCapabilityEvaluation} from "../research/creatorLongFormEvidenceReadiness.ts";
import {classifyEditorialGroundingSpanSpecificity} from "../research/editorialGroundingRepair.ts";
import {createCreatorScriptBuildSectionEvidenceAuthorities} from "./creatorScriptBuildSectionEvidence.ts";
import {adaptCreatorScriptSectionPlanToApprovedThemes,createCreatorScriptSectionClaimAuthority,extractCreatorScriptApprovedThemeSequence} from "./creatorHistoricalQualityCore.ts";

export const HISTORICAL_THEME_POLICY_VERSION="historical-approved-theme-v1" as const;
const empirical=new Set(["FACT","PRIMARY_SOURCE_CLAIM","RESEARCH_FINDING"]);
const uncertainty=new Set(["THEORY","FORECAST","HYPOTHESIS","METAPHYSICAL_CLAIM","EDITORIAL_INFERENCE"]);

/** Old persisted snapshots never acquire a new receipt or a new plan. */
export function prepareHistoricalThemePlan(input:{
 snapshot:CreatorScriptBuildSnapshot;
 standardPlan:readonly CreatorScriptSectionBudget[];
 sectionNative:boolean;
 storyStructure?:string|null;
}) {
 const v=input.snapshot.contractVersions.creatorHistoricalThemePolicy;
 if(v===undefined)return {active:false as const,plan:input.standardPlan};
 if(v!==HISTORICAL_THEME_POLICY_VERSION)throw Error("HISTORICAL_THEME_POLICY_VERSION_INVALID");
 if(!input.sectionNative||input.storyStructure||input.snapshot.strategy.narrativePolicy==="science_documentary_v1")
  return {active:false as const,plan:input.standardPlan};
 const plan=adaptCreatorScriptSectionPlanToApprovedThemes({plan:[...input.standardPlan],approvedStrategy:input.snapshot.strategy.approvedStrategy});
 const body=plan.filter(s=>s.kind==="body");
 if(!body.some(s=>s.ownershipBoundary.owns.some(x=>x.startsWith("approved_theme:"))))
  return {active:false as const,plan:input.standardPlan};
 const themes=extractCreatorScriptApprovedThemeSequence(input.snapshot.strategy.approvedStrategy);
 const tokens=body.map(s=>s.ownershipBoundary.owns.filter(x=>x.startsWith("approved_theme:")));
 if(body.length!==themes.length||tokens.some(t=>t.length!==1)||new Set(tokens.flat()).size!==body.length)
  throw Error("HISTORICAL_THEME_PLAN_AMBIGUOUS");
 return {active:true as const,plan};
}

export function buildHistoricalThemeAdmission(input:{
 context:ScriptPlannerEditorialContext;
 plan:readonly CreatorScriptSectionBudget[];
 permittedClaimIds:readonly string[];
 sectionNative:boolean;
}){
 // Preserve the existing whole-plan grounding and readiness floor; historical
 // theme matching is an additional constraint, not an exemption.
 const baseReadiness=createCreatorLongFormEvidenceReadiness({context:input.context,plan:[...input.plan],sectionNative:input.sectionNative});
 if(!input.sectionNative||!baseReadiness.eligible)throw Error("HISTORICAL_THEME_BASE_READINESS_BLOCKED");
 const baseline=createCreatorLongFormEvidenceCapabilityEvaluation({context:input.context,plan:[...input.plan]});
 const contextIds=new Set(input.context.claims.map(c=>c.claimId));
 const permitted=[...new Set(input.permittedClaimIds)].filter(id=>contextIds.has(id));
 const themes=createCreatorScriptSectionClaimAuthority({editorialContext:input.context,sectionPlan:input.plan,permittedClaimIds:permitted});
 const byClaim=new Map(input.context.claims.map(c=>[c.claimId,c]));
 const sourceIds=new Set(input.context.sources.map(s=>s.sourceId));
 const availableEvidence=new Set(input.context.evidence.filter(e=>sourceIds.has(e.sourceId)&&!!e.excerpt?.trim()).map(e=>e.evidenceId));
 const routes:CreatorScriptSectionClaimRouting[]=input.plan.map((s,i)=>{
  const authority=themes[i]!;
  if(s.kind==="body"&&!authority.themeToken)throw Error("HISTORICAL_THEME_SECTION_UNBOUND");
  const ids=authority.permittedClaimIds;
  const evidenceIds=[...new Set(ids.flatMap(id=>{
   const c=byClaim.get(id);return c?[...c.supportingEvidenceIds,...c.contextualEvidenceIds,...c.counterEvidenceIds]:[];
  }))].filter(id=>availableEvidence.has(id)).sort();
  return {sectionId:s.id,sectionKind:s.kind,claimIds:[...ids],evidenceIds,usedFallback:false};
 });
 const packs=createCreatorScriptBuildSectionEvidenceAuthorities({context:input.context,sectionPlan:input.plan,sectionClaimRouting:routes});
 // Contract checks run on the actual bounded pack, not a richer global
 // context. The old positional readiness gate cannot certify scoped evidence.
 const bySection=new Map(packs.map(p=>[p.sectionId,p]));
 const reasons:string[]=[];
 const groundedPassages=new Set<string>();
 for(const pack of packs)for(const unit of pack.selection.units){
  const claim=byClaim.get(unit.claimId);
  const support=new Set(unit.supportingEvidence.map(e=>e.evidenceId));
  if(claim?.materialSupport?.some(component=>component.evidenceIds.some(id=>!support.has(id))))
   reasons.push("HISTORICAL_THEME_MATERIAL_SUPPORT_MISSING:"+pack.sectionId+":"+unit.claimId);
 }
 for(const id of baseReadiness.evidenceDependentBodySectionIds){
  const units=bySection.get(id)?.selection.units||[];
  const factual=units.filter(u=>u.epistemicStatus!=="THOUGHT_EXPERIMENT"&&u.supportingEvidence.some(e=>!!e.excerpt?.trim()));
  if(!factual.length)reasons.push("HISTORICAL_THEME_EVIDENCE_DEPENDENT_SECTION_EMPTY:"+id);
  for(const u of factual)for(const e of [...u.supportingEvidence,...u.contextualEvidence,...u.counterEvidence]){
   if(e.sourceId&&e.excerpt?.trim())groundedPassages.add(e.excerpt.normalize("NFKC").replace(/\s+/gu," ").trim().toLocaleLowerCase("en-US"));
  }
 }
 if(groundedPassages.size<baseReadiness.evidenceDependentBodySectionIds.length)reasons.push("HISTORICAL_THEME_INSUFFICIENT_DISTINCT_PASSAGES");
 if(baseline.demonstrationSectionId){
  const units=bySection.get(baseline.demonstrationSectionId)?.selection.units||[];
  const anyEmpirical=units.some(u=>empirical.has(u.epistemicStatus));
  if(!units.some(u=>u.supportingEvidence.some(e=>!!e.excerpt?.trim()&&(!anyEmpirical||classifyEditorialGroundingSpanSpecificity(e.excerpt||"")==="concrete_observation"))))
   reasons.push("HISTORICAL_THEME_DEMONSTRATION_CAPABILITY_MISSING");
 }
 if(baseline.limitsSectionId){
  const units=bySection.get(baseline.limitsSectionId)?.selection.units||[];
  if(!units.some(u=>u.contextualEvidence.some(e=>!!e.excerpt?.trim())||(uncertainty.has(u.epistemicStatus)&&u.supportingEvidence.some(e=>!!e.excerpt?.trim()))))
   reasons.push("HISTORICAL_THEME_UNCERTAINTY_CAPABILITY_MISSING");
 }
 if(baseline.counterviewSectionId){
  const units=bySection.get(baseline.counterviewSectionId)?.selection.units||[];
  if(!units.some(u=>u.counterEvidence.some(e=>!!e.excerpt?.trim())))reasons.push("HISTORICAL_THEME_COUNTERVIEW_CAPABILITY_MISSING");
 }
 // Return effective, prompt-bounded claim IDs only. Empty conceptual routes
 // are valid in non-evidence-dependent sections; required body grounding blocks.
 const effectiveRoutes=routes.map((r,i)=>({...r,claimIds:[...packs[i]!.claimIds],evidenceIds:[...packs[i]!.evidenceIds]}));
 return {eligible:reasons.length===0,reasons,baseReadiness,sectionClaimRouting:effectiveRoutes,sectionEvidenceAuthorities:packs};
}
