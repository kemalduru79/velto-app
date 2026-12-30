import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Owner-authorized reviewed P0 artifact, not a workspace-generated allowlist.
const POLICY_SHA256 = "938eb04b677476f903b493adc8d42e68e32513ff2d22de2cb48b3b001686cf73";
const bytes = fs.readFileSync(new URL("./p0-scope-admission.json", import.meta.url));
if (createHash("sha256").update(bytes).digest("hex") !== POLICY_SHA256) {
  throw Error("P0_SCOPE_POLICY_INTEGRITY_FAILED");
}
const policy = JSON.parse(bytes);
export const P0_FILE_HASHES = Object.freeze(policy.files);
export const CANONICAL_REPLACEMENT_MIGRATION = "supabase/migrations/20261129115622_creator_script_build_canonical_replacement.sql";
// Approval for the candidate installation patch is recorded separately.
const V2_CANONICAL_INSTALLATION_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildRuntime.server.ts": "2ccc07709c9c94ea1a1c3f326bfbbe27850a5c12f4198d6ac2b009ec34c37cc7",
  "lib/creator/creatorScriptBuildApi.server.ts": "1beeb15fa9e84173b294e2a31c2b342a639b0a67afe03e570d9217c18e476527",
  "lib/creator/creatorScriptBuildClient.ts": "0f61c2d9a7befa0ee0d9b0ef0d0d0c43d9d59fe4b96ac83eb990402d348bd2f1",
  "components/create/CreatorScriptDraftPreview.tsx": "2712762e68ae2255e394431dc35d610db0f2c39e75f08fb5f2e6f992fa225533",
  "app/create/page.tsx": "b84c2715ac9413256720c826bbadf68879dd8af76af3afb2d14d9924b3cf92e9",
});
// Owner-reviewed November 23 rehydration patch and November 29 local persistence correction.
const CANONICAL_REPLACEMENT_FILE_HASHES = Object.freeze({
  "scripts/creator-trusted-scope-rehydration-test.mjs": "fbede52ce09e44c6d01e7db0011e1b052b67da17abf852f4605db03cb8546e03",
  "lib/creator/creatorScriptBuildPersistenceCoordinator.ts": "3478fc133d42fde3578113a37ad7733d7f0bb25a37b5f25eb94103cf58254ce9",
  "scripts/stage-0-19e4-creator-script-build-persistence-test.mjs": "b2aa671cf6507d0695a905647de6f4bce4ab74c6986880b2e84f58fd457c6d7d",
  [CANONICAL_REPLACEMENT_MIGRATION]: "f9135ea0925684efa642384c5f6f92aadd59dd227f011452704045d99102accb",
  "scripts/stage-0-9a-security-consent-baseline-test.mjs": "2b2dc15fde36d94f5198efa69f06e1a49752f2b2addedf4a1a42248daa0f86e0",
  "scripts/stage-0-8f-b-recovery-operator-test.mjs": "607e4e1009534819409f9f733d18ebcea2a107459bdb1b649940aabdf5943704",
});
// Candidate evidence recovery pins require separate exact-content approval.
const V2_EVIDENCE_RECOVERY_FILE_HASHES = Object.freeze({
  "components/create/CreatorCounterEvidenceReview.tsx": "e57b1afb20415dd4665af0f999a441c48af33ac5580b1aa842a55003f8ec9dd1",
  "lib/creator/creatorScriptBuildAuthorityCoordinator.ts": "4551703cac17968ff754ca74694f85558194557e08f713830d485f3f90d181c7",
  "lib/creator/creatorScriptBuildClient.ts": "27acddb384beedd366c2178db6f4433161593a0ffd603a9ddfbbeb870956edd5",
  "lib/creator/creatorScriptBuildProviders.server.ts": "dbadac879ae7cabf435c1e797a93970a441091939764f45fb138a318a7fe18f6",
  "lib/research/editorialPrimaryCoverageRepair.ts": "6b0ead42a843eb19b108129f0b5306eea0af5995c37dd0e636c4cf43b22913b6",
  "scripts/stage-0-19e2b-authority-coordinator-test.mjs": "83dc431b7c63de1391923708b10361167a91f5bf527879c47dca27a3ac09f376",
});
// Proposed claim-to-passage review candidate pins require exact-content approval.
const V2_CLAIM_GROUNDING_FILE_HASHES = Object.freeze({
  "components/create/CreatorCounterEvidenceReview.tsx": "f7420ec4f40828d04ca973acae831143ed431e046db39b8cbaaecaa51e1dd4a0",
  "lib/creator/creatorScriptBuildClient.ts": "f6b2fc42c1c3d53859e66a1181d02e0ccf6912cbc07393e8ee3427ebb3675983",
  "lib/creator/creatorScriptBuildEditorialReview.ts": "0176ce73b2aa473f0cb41bdecbceb39107ccc6c6898dce0e797ee15f21ebeb79",
  "lib/creator/creatorScriptBuildResearchEditorialCoordinator.ts": "094937c46b45f5252e7ad9be2dbfccd24f1faecc2a9b8452c3ff64799e555baf",
  "lib/research/canonicalEditorialGraphCompiler.ts": "58ec40e596153d8d581d1a522ed4731723a55ea8853041a97df0a0944e6ce89e",
  "scripts/creator-integrated-workflow-browser-test.mjs": "1d57c7f44d4c755c5a0779909bc425da6a6c54308a0edc74410daba073ab6248",
  "scripts/creator-integrated-workflow-test.mjs": "2525aaa20b2c0fcd1d52e823cfbdcef1dabdae20786448deab462e36cf5e451d",
  "scripts/creator-script-quality-browser-test.mjs": "65f2f848ba365416f1c85f456affb3ef48888eabdce967d571a88b5198b30c62",
  "scripts/stage-0-19a-canonical-editorial-graph-compiler-test.mjs": "ae5d5f539c706e819e8058fa3e80ed8289ef1eb25176fdcbfff5d293bd9102f6",
  "scripts/stage-0-19e5a-creator-script-build-runtime-api-test.mjs": "e35ef85e2b1a7f81767b0d9e41c31ad81ed23dcc2932d7402710d70117bc6278",
});
const V2_LEGACY_DRAFT_RECOVERY_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildClient.ts": "07f3fab46787a3eb4167985ae2cff1acafd12573c4624d1e4703b633a23fc2d4",
  "lib/creator/creatorScriptBuildEditorialReview.ts": "f15fc89eeb34d76eccf09730942e472b0724c16ebfc18017b195f4e863be8340",
  "lib/creator/creatorScriptBuildRuntime.server.ts": "d210b92817ad5abe2a4dcebd8eab209758f0c0a09cb002a310f9db0e55a5bf28",
  "scripts/stage-0-19e5a-creator-script-build-runtime-api-test.mjs": "bcf535acb66a682a74aeadb8b1fceb08e8c6b987bbf8ec091374e442f030a217",
});
// Pending exact-content review of required-source HTML passage acquisition.
const REQUIRED_SOURCE_PASSAGE_FILE_HASHES = Object.freeze({
  "lib/research/originalSourceAcquisition.server.ts": "d1da895c3394d57d9735e2560335a490ca530f1ffc3a332307506c6a700b8965",
  "lib/research/originalSourceEvidence.ts": "97416997fa7bcfb2f6eaa723e68306562950538494b709165c020d65fbafbad9",
  "package-lock.json": "c4b01ed5767bc0a01eaaa2d472515430cac3cfc18946b90c91a97b3c6821e67d",
  "package.json": "f2289769958caadb62c1b3b5389b6eadd01da1328eda54fd62c6ead091a16fe5",
  "scripts/beta-data-p1b-3a-smoke-test.mjs": "5ade6f8c439e67cd84ddd82fcf6bf1ca04eb7a28f9aef792699748b682dd11a4",
  "scripts/beta-data-p1b-3b-2a-smoke-test.mjs": "e6ee73af24faec0159281b6c9c4931556d4f5a6e0b09d6a9ae4e59555d1637de",
  "scripts/beta-data-p1b-3b-2bc-smoke-test.mjs": "a2dbb3d9ca0d524fd74e64ec6220064a605cb0dc1ffe93accd323492bac6d721",
  "scripts/stage-0-6-smart-asset-reuse-smoke-test.mjs": "d710ce90ea6050b78ac5ec5e5b2261a4d98ac150d61bdf1731ecdab18856f01b",
  "scripts/stage-0-8f-a-health-observability-test.mjs": "44f9423d5b93363e69cd8db5473f7932e8d881e7b57174957c6c02f0bfc3684b",
  "scripts/stage-0-8f-b-recovery-operator-test.mjs": "06147b46b4b8828e2db943c652af93de9c93deb8aa0459ddf5578c436eb7561b",
  "scripts/stage-0-8g-architecture-closure-test.mjs": "f7524e73336f0ad3bc5cdccdd9b930a2f9f1d7976e6b2c2db5f2a6be8f9e2425",
  "scripts/stage-0-9a-security-consent-baseline-test.mjs": "b981e63311d36958083a5fa98f860005e02578fcdba9c0bada66cdf1baa89a7b",
  "scripts/stage-4a-creator-refinement-acceptance-test.mjs": "555dbbd1203ca8fd34c0cea743c8bb42683bcb782f4b72ba5b6b158257ee084f",
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "3f51f2f205b1038b77384dbce2b9f6ef75d01eb829d8e02b73bbd9c844b469b5",
});
// Proposed exact contents for fresh required-original-source Build wiring.
const REQUIRED_SOURCE_BUILD_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildAuthorityCoordinator.ts": "7f617274c4e960df53fddb196f1c8f4407e6fae5c9e1ebaf1d3ff39a9c25a316",
  "lib/creator/creatorScriptBuildProviders.server.ts": "cb975447c7f525fa1f8e17dade3b4ca06c7eb5811f79374f3dad78c558c075c2",
  "lib/creator/creatorScriptBuildResearchEditorialCoordinator.ts": "ef59b0a3fa7cd424bd7954bd8c6ebde77d57171992bed13b74f5d142a079cd70",
  "lib/research/creatorResearchIntent.ts": "cc51a7289fde5ef7a0821a67ee9e213e2d25ad39c280e2769cfef03cc8786094",
  "lib/research/editorialEvidenceSpanCatalog.ts": "bca22e80c2bcad234b31315d292b03033d737c0938768c15feb854cb40b42020",
  "lib/research/editorialPrimaryCoverageRepair.ts": "69e6029279cf986e07d871ac4f794c98813d5f850f5d309eb1339cea507e9f1b",
  "lib/research/originalSourceAcquisition.server.ts": "b4f7cb9c435f980c827ecf4cc28502af49ec452617b683b2797d1dbf9e6598a2",
  "scripts/stage-0-19e2a-research-editorial-coordinator-test.mjs": "257d640e911a76cf8f5b1849c65c257c0bcca959c7f6661c66ba7f161dc04705",
  "scripts/stage-0-19e2b-authority-coordinator-test.mjs": "173212bf4837043ab3f246db6e0d4d71a564e80513c85d865184d5f7b7da6fbd",
});
// Exact reviewed M2 claim-origin proposal.
const M2_CLAIM_ORIGIN_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildProviders.server.ts": "1fb4a774dd2897650a56a4b9f9399cba4e44ced9a229a73fc2612d3f8ebfd7bf",
  "scripts/stage-0-19-editorial-adjudication-recovery-test.mjs": "d4086c8dedf3e93420af1661f233ac008c6e27fc7fc2fb1b9508885896271f53",
});
// Exact reviewed M2 claim semantics and source identity changes.
const M2_SOURCE_IDENTITY_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildProviders.server.ts": "6bd37ff6898c625ab31dda88bdc4364f2f894c593a317754c702abbc270e2d11",
  "lib/creator/creatorScriptBuildResearchEditorialCoordinator.ts": "3afbfa1f3e617ddcdd950f9fbb452f06ab101e6ae1f052977be02cfe5ee86b57",
  "scripts/stage-0-19e2a-research-editorial-coordinator-test.mjs": "e762055c132071ec3a660563f44599ddeb085c87c95b248e226ebc6d797138dc",
});
// Exact reviewed M2 pre-freeze grounding changes.
const M2_PREFREEZE_GROUNDING_FILE_HASHES = Object.freeze({
  "components/create/CreatorCounterEvidenceReview.tsx": "7cd2598b9e62cc64575f0511ebbfec93c149df243fb80ae80f654414bc11f156",
  "lib/creator/creatorScriptBuildEditorialReview.ts": "dcfd8ec34b972638a73e0816903f2c21ec742dfaa398cbfd34e5c8eb1994aa2a",
  "lib/research/claimEvidenceGraph.ts": "039f0ec6f3c4da352cf9736b5a58b3f0f40fa8f19ba373b464a505347d1c89f0",
  "lib/research/originalSourceEvidence.ts": "d20d8c96a516c19376d450cc0d70cc716bebb93b063db1f847f721950aa73807",
  "lib/creator/creatorScriptBuildEditorialGrounding.ts": "d41c6f0a4134d2367f78beca4c173d4e8e5a48f0b65b2ebdc3730148571cb069",
  "lib/creator/creatorScriptBuildEditorialAdjudicationRecovery.ts": "20e05b18a6eb02f032793655434bcf3f01884db5020ca3c307373b99695af92b",
  "lib/creator/creatorScriptBuildResearchEditorialCoordinator.ts": "79c6cd095b42a58ab60d006ed6d5328906f8249eb8509bc51cf8b3464e334c65",
  "lib/creator/creatorScriptBuildRuntime.server.ts": "4be6b4806853ef2778f42f3c500150c2ba6105b3c4ed858a5fb7830262660d90",
  "lib/creator/creatorScriptBuildProviders.server.ts": "54812011914bb86abed87199f224531d465cac4ea5da069c46e2d47b1c0758ca",
  "lib/creator/creatorScriptBuildClient.ts": "4c0fb057f592f90d2a6332c386f1249cb67b4c18fd1d4cf13fb83967c8eadf3b",
  "scripts/stage-0-19e2a-research-editorial-coordinator-test.mjs": "719214f97b0287fbe49f4555b784b0e0eb8db19631d2a21b49ea434d6560444e",
  "lib/research/originalSourceRepresentation.ts": "81a158f798f04971e06d08e06b55f09b8e1bff55aba68b9711676aec091bd864",
  "lib/research/originalSourceAcquisition.server.ts": "856ab80c72f6f116522f96c479accc070568643d8db43f75662b284d31297469",
  "lib/research/creatorResearchIntent.ts": "7cb850ea00028ce4f4d8edc5182c00cf98f5e71005c125b05d7dfda4226850dd",
  "lib/research/editorialEvidenceSpanCatalog.ts": "57117259c851df0483948c0ef533fbcff35c88d4f9a69ff63f82b25bd750f317",
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "5826bd26655942d1474e0f128a42347bcb29053510728b27ca5c85718404f24c",
});
// Exact candidate for editorial canonical-expansion capacity, pending approval.
const M2_EDITORIAL_CAPACITY_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildProviders.server.ts": "c11a09cbf72217ae9767d983f14a045eeef92d375be46f907550f808a99d0f96",
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "f39a03f658cdf94372781113391edb082f47adab33e7d6b184883f6b59ce9393",
});
// Exact Luna evidence-support candidate, pending separate approval.
const M2_EDITORIAL_REQUIRED_SUPPORT_FILE_HASHES = Object.freeze({
  "scripts/stage-0-19-editorial-adjudication-recovery-test.mjs": "e176a1a092d7efe77e8fbf6251e3451dfee9505587df34e2d50bf2a92899958f",
  "lib/creator/creatorScriptBuildProviders.server.ts": "e75b701ddb0036e77793cd64b21fd400ce15630e0ac64dc567dfde25404b1993",
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "810eb24ea494776c09a3ec3acf01392db3ec990bb4e6048512541634c89878c2",
});
// Exact Source-Bound Evidence candidate, pending separate integration approval.
const M2_SOURCE_BOUND_EVIDENCE_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildProviders.server.ts": "305e7b3bb6dce8ba15c0ba36768b4f3a0ed96586fd78ff80b5939b74e0b232c6",
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "bea611d54b898a3cb1dafe75b7f031109678e4892d4391b0fa8b280bfb4d1211",
});
// Exact integrated PR #46 offline scaffold and its compatibility smoke test.
const M2_SCIENTIFIC_V2_OFFLINE_FILE_HASHES = Object.freeze({
  "docs/CREATORLAB_PR45_SCIENTIFIC_REMEDIATION_PLAN.md": "616b119311af72de02e160396cab02a1aa070c10f863f428446d50a7501da78c",
  "docs/CREATORLAB_PR45_SCIENTIFIC_V2_STEP1.md": "c8906138d43be8b22cb367710841ed2f01c8deeffdd3ba2bfb9a06810a17e82a",
  "lib/creator/scientificReview/index.ts": "dd0722dcdd20545ea6f2c7b490c502bb8a3702d5470d6fae124ac43a37dc42be",
  "lib/creator/scientificReview/runtimeProfiles.ts": "87a718123f2551edbd99e85384ad2f6dc1398314fc6f48b7ae2fbcedd86eb834",
  "lib/creator/scientificReview/runtimeV2Adapter.ts": "b2140add49df7b64e0554a02a524120dda09ee44a1c54eea7e5e40758f2915a9",
  "lib/creator/scientificReview/runtimeV2Contracts.ts": "911596c0fbc575d01422a8b635be470a35810eb02f791ece2f8f9eef2b438963",
  "package.json": "cbc3f26384bd8697f7ce79ac0a9ec3f3e8991e6b9a94deed03f9fb4107f21869",
  "scripts/fixtures/scientific-runtime-v2-protocol-probe.py": "873b8a7670cbfa06d524e5a7cda0f7befa91e0209ab4b81cfa2c42beed48b989",
  "scripts/fixtures/scientific-runtime-v2.mjs": "5026404df5751efc7472083402c03e9bf7be3e87b5a8d7d921fb90d7bd508d0b",
  "scripts/scientific-review/scientific_result_v2.py": "aa989b4bf6b8d2f4894477c080814fe018d3a3450fce310e65c07442e96a2252",
  "scripts/scientific-runtime-v2-adapter-test.mjs": "0b73ceae3eca74750965c069407d6ec643dd9b61ee187f51493acc92df1209a5",
  "scripts/scientific-runtime-v2-contracts-test.mjs": "16246ed2be6b930c25cc81bdcc67fc5a80f5724b2212c580afde323aadeeefa1",
  "scripts/scientific-runtime-v2-test.mjs": "27994610b2522798d48450e1c44298c71edd1aa4093f5f80ff95aebd859fc425",
  "scripts/stage-0-6-smart-asset-reuse-smoke-test.mjs": "a0d2c52cd800a2d3342e7ef44d0583371e733a9088885ef3d1f70ebc6edd97b8",
  "scripts/stage-0-8a-critical-regression.mjs": "f45a104b4b08aeef9c3d66d95da4c3ab4fafbaa140ba78753bf1d2a6fb0531bf",
});
// Linux UID isolation and offline supervisor/cleanup candidate. No live runtime pin changes.
const M2_SCIENTIFIC_SUPERVISOR_FILE_HASHES = Object.freeze({
  "lib/creator/scientificReview/runtimeV2Adapter.ts": "52e0e4b77844915dc1e71ad1ee3a2a0c30f478834acdc4211c1373d810743f1e",
  "scripts/scientific-admission-v2-linux-test.py": "a9321994ffd6f93101c919a97e2168926a7f82c00720cefdd761858ee010ac7c",
  "scripts/scientific-admission-v2-test.py": "ee6c021e9c7341131c592c7a17cc9c0cf9c2c2452c51f54e9686de9396e0613c",
  "scripts/scientific-review/scientific_admission_v2.py": "13ceef232b5d8b2ae1cd3770fe8c21cd1823d7603707329f55348f573e4393a2",
  "scripts/scientific-runtime-v2-adapter-test.mjs": "c6b6a7df64cd7dc4a6548540c5459de8c8028cae5cf0c31c0da7f9f93c448f51",
});
// Exact isolated two-package security remediation candidate; historical pins retained.
const M2_DEPENDENCY_REMEDIATION_FILE_HASHES = Object.freeze({
  "package-lock.json": "4b5cc5cdf6236331bb72ed976bccd09a4bea117fbb9b3951b0e405218f98af79",
  "scripts/stage-0-8f-a-health-observability-test.mjs": "fdf8ddd6a79e8cc0b8aed305b95c23b24d7c34dadc6adc02782785ed22ab3f8f",
  "scripts/stage-0-8f-b-recovery-operator-test.mjs": "c5e0101fa385313c9388724d0fbd93ec336efbd616ee9a4b613514742b5ebf7f",
  "scripts/stage-0-8g-architecture-closure-test.mjs": "0ca4b629a1afa9905fe6820bf8d87cb8cd4ebff8a00cac658c9988754e15bf51",
});
// Exact focused-tested capture v2 and checkpoint resume candidate, pending full acceptance.
const M2_HTML_CAPTURE_V2_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildResearchEditorialCoordinator.ts": "897c679ba14b7a7e5ef60626e58c425f31d05022d219ab092ac9bdf1ea0981bc",
  "lib/research/creatorResearchIntent.ts": "a89ad200b77b37425be5f536b09ae526c2f6b3ccdcb8465757cf1bec3d3c72ac",
  "lib/research/editorialEvidenceSpanCatalog.ts": "1009e7fcc7b3783865e83324f6a772d5aae94b664ce15644579f6a639c95fa47",
  "lib/research/originalSourceAcquisition.server.ts": "af0aaa8cec9b63cf358a011d5bb08dae290e1eeb7589228c9e1b89143a0a741b",
  "lib/research/originalSourceRepresentation.ts": "e62c59fe3968dd0227d7c676f760e16b95b4c892ad37ae14c477f618df1b131e",
  "scripts/m2-html-capture-v2-integration-test.mjs": "4a98c16202958b8e71b3be72d73b5ff90d8cdb2215472e71356175d9ef6e23ba",
  "scripts/stage-0-19e2a-research-editorial-coordinator-test.mjs": "37bcc416e3e1f0ae9dd318caf194f43b4f3221eff17776d28498da03ce740b8b",
});
// Exact combined M2 editorial and M3.1 editorial and finance candidate.
const EXPANDED_SPRINT_FILE_HASHES = Object.freeze({
  "scripts/stage-0-9a-security-consent-baseline-test.mjs": "3716cf5df282af9c1d12858d2d20a6a1d935924b7a0e0de71e5c42c6d499dd54",
  "lib/credits/engine.ts": "6f84c9ed24cfb8f2725c0bc39ca92c9abfe3ee00aedfd5511e9678814b4ddf3d",
  "lib/credits/supabaseCreditRepository.ts": "d2f09c538c84eae3409e73bcc9590d3fd3311a55cbbd610930bf24e6d0e6923f",
  "lib/economics/betaBudgetReservationAdapter.ts": "fc29df6af26ae0b75f14d928ece2bd8eb355518885c0ab2d0169588a368b344a",
  "lib/economics/betaMicroUsd.ts": "791b446dd89f0a5fc0714a750690c8b34e537dbe9e76c6b46c71e3f89f4ebc86",
  "lib/economics/betaProviderBudgetPreflight.ts": "b66edb125302dcac6f780f73647ea55b0107ebb3599909657eb32d7e78b9f13c",
  "scripts/m31-beta-micro-usd-boundary-test.mjs": "51800f42ae8bc36d224dd7a4118a3d3d7767044e33785101848ff75e9ccfd80f",
  "scripts/m31-credit-amount-exactness-test.mjs": "40551fd3a765f869c982b88f4c0b1ed581f6eae76fbbaf04252b2a7e24979f23",
  "scripts/m31-credit-ledger-response-boundary-test.mjs": "4b962d97719ceab1c07cb54cbf62fc92a1e42e883f96d9fd7291775f219ae2e3",
  "lib/creator/creatorScript.ts": "32f97d08eea8549cf9b7678fb906eb5e48e6d9ef1f114b5cc2a5247764232037",
  "lib/creator/creatorScriptAcceptance.ts": "75b7fa595783e4b46505550ea6029e4a1c5d16f3f5754a5468453de0d1187879",
  "lib/creator/creatorScriptBuildAcceptanceCoordinator.ts": "b1a1f2b52468c9d290af72716213424daa9d1b6486ac13c0347fc10a3ed17d87",
  "lib/creator/creatorScriptBuildProviders.server.ts": "b469d3e0f377d8522b8beee8ee1b3c0e1497dcdc0e7b3f78054c07bf9fafcf37",
  "lib/creator/creatorScriptBuildScriptRepairCoordinator.ts": "fc89343210a2249171bde4303f5d23ce8cae059ca9e623182fd087f4bfad828c",
  "lib/creator/creatorScriptBuildSnapshot.server.ts": "f2df37914390529abbb294a6b99e879c6f611b7bdefa525aec4ac858ed60ae52",
  "scripts/m31-body-narration-critique-test.mjs": "15d2b9bba58a43cfb6312a3da6e35a32063c057d7d97a3a6f442899b3c58d6c8",
  "scripts/stage-0-19-live-repair-provider-request-test.mjs": "c8ed68c779d5212724c23d974f807962b7c17ee63086791f5fe50b046f50e78b",
  "scripts/stage-0-8a-critical-regression.mjs": "9bcf000f6f31326cb5221efb459237266f18d3e160e72e9c41ae0a7808e2f1ec",
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "c1c70e23d4957611406ecd4a415bbf2214410ffd04f8e4b0ea2c01ec5fb52159",
});
// Exact focused editorial request and economic snapshot candidate.
const FOCUSED_CLOSURE_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildProviders.server.ts": "06d8d881393fd96f6fd74190f447a9d2d61e1d7faed5ecb4a73e9dd7ce429fb1",
  "lib/economics/usageAggregation.ts": "bb1ef6de19d12bf390b9e1a55c24d39dfdddb8d25d7d9ce85e228ae144bf8396",
  "lib/economics/usageService.server.ts": "25a16b7359741d8979f1d51ffacb97d283832c3dc1c52baec9a42979d68bd962",
  "scripts/stage-0-10f-usage-margin-controls-test.mjs": "4f89e460a31206fd1fbc46606b43e6da71eee614262c8f52f36b880b36226762",
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "f829e9a10c2ce394c0e68a5087a7c2f654a716ff303efaafca2467801a804c51",
});
// Exact CAP12 source inventory and regression candidate.
const CAP12_FILE_HASHES = Object.freeze({
  "lib/research/creatorResearchIntent.ts": "b3850080309a4b3cd58c9546cc38a4e9d5b4d5fd820a6c2ef2e09998d11be132",
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "76337b2153d2ffeb86b848471b7a3b4090bbc2d2391439428278ebc8101d8639",
});
// Exact development-only TypeScript ESLint and minimatch remediation.
const M2_TOOLING_REMEDIATION_FILE_HASHES = Object.freeze({
  "package.json": "b0c34db91ade189634960787efe7a4881f9bcf2b627f1765d51887acccc525ac",
  "package-lock.json": "ec30c4fe0fd759d6067f6a1a5413ac36de7c8f0aaac7e83b5c1e39572b6c2eee",
  "scripts/stage-0-6-smart-asset-reuse-smoke-test.mjs": "ddb3d712721ca33c051e0ed73e1beb4b683741bdfa29a3bc63606795866fe6c5",
  "scripts/stage-0-8f-a-health-observability-test.mjs": "92dd1ab0808a13eab4a91fe4f3149f2cd05e28586b55fe81d42c4d02af179275",
  "scripts/stage-0-8f-b-recovery-operator-test.mjs": "6d382bf5ecd069a7d4cb587db1c4c6f010a27b9c21e46b741ecba601718a4114",
  "scripts/stage-0-8g-architecture-closure-test.mjs": "5562d030f3d093258eeade2ec16ec446719402ce5a8a65bac684fd533a10e62e",
});
// Exact CAP24-R3 integration candidate. Preserve all earlier content pins.
const M2_CAP24_R3_FILE_HASHES = Object.freeze({
  "lib/creator/creatorScriptBuildEditorialGrounding.ts": "1bae90d2a2ee8e689354dac24b49af7db7d11155c2259800972fc9c665d1c523",
  "lib/creator/creatorScriptBuildProviders.server.ts": "d703441e6255553a15275ea00d48d47a86822b847e8d9ee2f1f98102aa1e62e8",
  "lib/creator/creatorScriptBuildResearchEditorialCoordinator.ts": "605bb94a00bc70159a3b934cd74e9e412f8be7c04e74891b6e028678269c46e4",
  "lib/research/creatorResearchIntent.ts": "9374c0f053a37768a8f9420b0379c19a33020a8d72ea202064fb7cefade5a1fd",
  "lib/research/editorialEvidenceSpanCatalog.ts": "ec84bdce67638bb8f01458ceba6795be93d12fb6aa9e30d3df03e3794754bd96",
  "lib/research/editorialScriptContext.ts": "f4846e1b2c2ffc76998f8c06419e36b7174a801b0571537ee76a8dc1d654b060",
  "lib/research/originalSourceAcquisition.server.ts": "8a45ca86c9cbeebfd9bc0443a63bb479b360a9f92a6f836996f99f73375c3ae0",
  "lib/research/originalSourceRepresentation.ts": "dc60567d4ba4b7124c765da302319649fe58fd3603202761f52ce70e97089712",
  "lib/research/scriptPlannerEditorialContext.ts": "ba8413bfd9c837f1d5d0e841fd85153b167f70cc4b06f839c75800682637a670",
  "scripts/stage-0-10h-2h-script-planner-editorial-context-test.mjs": "43e7e445b200dfcf68d9203827cb744172a0be0617ef408c8ba97974a1ff36df",
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "8b31b7a999993d2fec7927da0be46758018aaff51a9d4b70536ec643a6c8440d",
});
// Exact CAP24-R3 successor with budget enforcement and focused contracts.
const M2_BUDGET_CLOSURE_FILE_HASHES = Object.freeze({
  "app/api/creator-script-build/route.ts": "8397940543b53963188da575081463c777a3590d5fbb4a03efd2bcfaf013374e",
  "lib/creator/creatorScriptBuildOpenAIBudget.ts": "5be5faa3625b27e88c47d6a997963c4a430af683e47bc24501c8db38275efaa5",
  "lib/creator/creatorScriptBuildProviders.server.ts": "4e5b86dc4b67f530675c02b31d4f7562b943e5f6adc965e39c5a191aa45f88eb",
  "lib/economics/pricingCatalog.ts": "4f27e5051a91c883de244ecbc17e3714e4ce1a351e5c959deb646e190642b357",
  "scripts/m2-script-build-budget-test.mjs": "fb2cdf9f577ac0ce37904c1506175d1c8201332265596d3f60043aec8a3132bd",
  "scripts/stage-0-19-editorial-adjudication-recovery-test.mjs": "c4278558f10129125bc4d26954fcd90e9b1e7f44aeb954f00c5c40714bd72f42",
  "scripts/stage-0-19-live-repair-provider-request-test.mjs": "a1b6a6d88d32d9626e7c57342c0cbdcb3ba4ca3d041106fed838f4413ad0395e",
  "scripts/stage-0-19e5a-creator-script-build-runtime-api-test.mjs": "5458ab02d5f3590b65b544cdee8733e136fded5272c43c121eaa96246dd096fc",
  "scripts/stage-0-19f-f2-script-model-upgrade-test.mjs": "bc5c676abeeab28a655be620a6765d24ef39914877a845f3ef44c1fbc59b0e68",
  "scripts/test-support/creator-script-responses-budget.mjs": "00cba1d80b1415a62ad99dad157b0994a9efbd83f25a4aa4da8338d9dd8508f3",
});
// Exact M2 economic activation candidate and offline transaction fixtures.
const M2_ECONOMIC_ACTIVATION_FILE_HASHES = Object.freeze({
  "app/api/creator-script-build/route.ts": "781b8bfe9725bdb9f2ca3fed7cd4721dab344c2b0b3de376e2478f1a4279335e",
  "docs/m2-creator-script-budget-v1.proposal.sql": "579d32279c91f682182a2cf8fa2b13ffad3e9876d6873fe59f4f756b4ae337cf",
  "lib/creator/creatorScriptBuildBudgetRepository.server.ts": "625cf9b37b169e0ee31b16144ab7e9e23607df5248c64d42b6b8fe66ba45da2a",
  "lib/creator/creatorScriptBuildExaBudget.ts": "fa8b22b7f256ee319026450321c1518bd892952802f49e2386f24f249f103cd8",
  "lib/creator/creatorScriptBuildInputCertification.ts": "8aa072ec42e0bdc6da72efc4d0d08791444b1ca5c18fb8fc348903985023d7dc",
  "lib/creator/creatorScriptBuildOpenAIBudget.ts": "45e6f434bf74126d3a362d6c8e3cb6ba79220fcbd8bc042321d46c0d688b4aeb",
  "lib/creator/creatorScriptBuildProviders.server.ts": "926d5beae2f95a25e3604e642c1a109047d9f87a853e0ae59b0623afdadc3202",
  "lib/creator/creatorScriptEditorialRewriteProviders.server.ts": "b7cf41923db029013fc673e0c0a9ebf0b36768ace6382a1e1698c6bcbc68f041",
  "lib/economics/pricingCatalog.ts": "0300fcb3030bb05a378d9c65429d97b610242539609cd551cbeb7a9d6aaa8b61",
  "lib/providers/research/exaAdapter.ts": "6b8dfd93590d8f2facae0f8b2f79c94c7e5c250040e6f82f217accb16fa35c45",
  "lib/research/orchestratedResearch.ts": "e888e1f69c4284152b44a8858ae9cb75a8ffead1c46ead703f66aec68cf272a3",
  "scripts/m2-budget-ledger-postgres-test.py": "16ba50303a5c648023f21c7f8848a38470865e0aa4784aada03579cc12661233",
  "scripts/m2-economic-activation-test.mjs": "c769ef97bdd4e506fd3474d45840433bcee348ba9b1255d4a582013d8bb6814d",
  "scripts/m2-script-build-budget-test.mjs": "c6c4f2bf9b399ba6103d39a2c6d474a59cb68c09edbe2fb256e7bee924d77cf1",
  "scripts/stage-0-19e5a-creator-script-build-runtime-api-test.mjs": "3d3d5c1bf2dac75539ecc57b154df16ae38f3ddd8491f7a7ce3a6efc3991fec4",
  "scripts/stage-0-19f-f2-script-model-upgrade-test.mjs": "e0fa9ff713e4d486eea16788ddb6bb972b190a4bad0f372bbc131001ecc71033",
  "scripts/test-support/creator-script-responses-budget.mjs": "fe95e4668526d84bc3c042be7b4915f957a4f997099ac2dcde4ee6c102d40f00",
});
// Canonical consolidation: align the existing test with the R4 claim-local
// quarantine contract. Only this exact test revision, not a path exemption.
const CANONICAL_REGRESSION_RECONCILIATION_FILE_HASHES = Object.freeze({
  "scripts/stage-4b1-controlled-live-acceptance-harness-test.mjs": "a46c10dcaf0163c1461d9665f0fb56a8f76efb1672d7a578ccfb1ed30e806fe2",
});
// Exact historical R4 canonical reconciliation and synthetic test updates.
const CANONICAL_R4_RECONCILIATION_FILE_HASHES = Object.freeze({
  ".github/workflows/m2-hosted-quality.yml": "28e8bee203cc73dfaa3eb0f77b16f8143b7638a7cd03386131a605f4fdb598e7",
  "docs/m2-creator-script-budget-v1.proposal.sql": "b9cc0876463926e87c6d90b70170c9134d409c380d037a2885af390270281b13",
  "lib/creator/creatorScriptBuildAcceptanceCoordinator.ts": "827c52babe501b129279b68cafd4e5b3a19a2b3f7d4101afdc8a5c7f0a1f2edf",
  "lib/creator/creatorScriptBuildBudgetRepository.server.ts": "09dc48309c2e589f2be0d4ed38b280ffabe81eeda007f3c1d92fa40c626d524e",
  "lib/creator/creatorScriptBuildEditorialAdjudicationRecovery.ts": "db5c4cf098e03008693f98374888e611259a507d3e33d40f64596395503338b6",
  "lib/creator/creatorScriptBuildEditorialGrounding.ts": "5945506b8de75e2bca59f115039395ec65585760513647b45c7b11f9ddc257c5",
  "lib/creator/creatorScriptBuildFinalSemanticReview.ts": "15c5f5529b6b6d1fece243b73ff44a877888ebc4a43ed23e7059974eea2add33",
  "lib/creator/creatorScriptBuildFinalSemanticReviewJournal.ts": "680cb2cbe4acc5f4b58e8c417e3fb618ebfcbbf19ea9ab34ffaf70cd2f412e24",
  "lib/creator/creatorScriptBuildInputCertification.ts": "7fac67ad022a7fb3585ace50da4f39e91a2e1f08f83a43d64c03cebe0f405590",
  "lib/creator/creatorScriptBuildOpenAIBudget.ts": "9b15191631956c4b60c8b202bb960113efe33dec1866bbf264fb258133297cdf",
  "lib/creator/creatorScriptBuildProviders.server.ts": "29f81655bfd64118e0ec774d80fd380df8217b67ce75a90bc4a549ecb1fb6fe9",
  "lib/creator/creatorScriptBuildResearchEditorialCoordinator.ts": "884e8d0e772b98b239a8c7be14b76650b2f406b66bc52fa6ce6c2228269913dd",
  "lib/creator/creatorScriptBuildRuntime.server.ts": "74d2559fdf920b941d9c51f76ff64ddffd89ad7c90f23d76d8af77ce4c262ceb",
  "lib/creator/scientificReview/betaExecutionBoundary.ts": "3939030b25f8c60c68643f95f006c01806a6b0c6d9844ee273f170e35144cd93",
  "lib/creator/scientificReview/calculationRunner.ts": "93e7b07a4fb4afffcee4c38e54da4a73c441ce3e3a38546911a6db8bd41f66ce",
  "lib/creator/scientificReview/containerRuntime.ts": "12a2b5b23a4d3e2ba6d7acebc3c4c066113baf4de6a03bc0be1b71408353f43c",
  "lib/creator/scientificReview/orchestrator.ts": "32e75cf64a3e22d9afda4f81f35a1186dd56cd42a73a86a6c2ea025aea64b3ee",
  "lib/creator/scientificReview/runtimeProfiles.ts": "17be77c4579d0515ac5d5e0ff6f92480802aca38b6f5be028584fb861ae8dbef",
  "lib/creator/scientificReview/runtimeV2Adapter.ts": "f9ab613bf3ba944c8ea74990af291f45c89c31ce192fa771036572849d18cc9a",
  "lib/persistence/creatorScriptBuilds/repository.server.ts": "8c67d47c72b6e2ebba28b15529282c56d524e235017b0293b8914a7df2133b2a",
  "lib/persistence/creatorScriptBuilds/types.ts": "edbe15953d1da317ff99ce5613001cbbed19ac5f120ffd41341fcac46518c232",
  "scripts/creator-integrated-workflow-test.mjs": "16f9f39450b5a672defce293dd0cb7ecb27302e0e26e969e0d2574b5d3be12f5",
  "scripts/creator-pr45-scientific-runtime-integrity-test.mjs": "9c045f86bf52f780f5de99a262e461f6858ef1af6b82d6040e0d35b0025e20af",
  "scripts/fixtures/creator-integrated-workflow.mjs": "0acf2683bc92497b96f5677da85d75c05dfc22ef3e72345f282c75894e09af26",
  "scripts/m2-budget-ledger-postgres-test.py": "6642bd9d36034d162d08dfeb7a2ecd5081720a1fcce8c85fbbe8c929a379b541",
  "scripts/m2-count-admission-postgres-test.mjs": "ed9d67f0ec053c77d11d12004117a797bdb68b22d1958e74649cffd7fb935497",
  "scripts/m2-economic-activation-test.mjs": "97c1cc1c05c06fa1ff843e0e6c74f444a0733df8e6110ff53a04418fe98fc08a",
  "scripts/m31-body-narration-critique-test.mjs": "bb571538de2baaee260514b0257e2ee4b8deeea350a7b296c1512f7a36b12768",
  "scripts/scientific-runtime-v2-adapter-test.mjs": "1ca8d351d72fc3b06b1c85dd5e223b5761df50cbbad49f6a75a42a54bb56560b",
  "scripts/scientific-runtime-v2-contracts-test.mjs": "8bd566ec65ce96947e8a687a06caf6beba3834364c636dceac488e7f8aaec9c2",
  "scripts/scientific-runtime-v2-test.mjs": "c2001bd177f571eaadc0833f796d7b21b3608bc1e76b10b774524d9e2fae6c04",
  "scripts/stage-0-19-editorial-adjudication-recovery-test.mjs": "92e5c395674d36f2c5c65611ac54898dc3bdb76fd9981d5a63d516e7e9b86461",
  "scripts/stage-0-19-proposition-kind-refinement-test.mjs": "146bcb5b2d12d3ce815daf6e18e3e4fe0ee0c685582cccce836d2a4ee75b562d",
  "scripts/stage-0-19e2a-research-editorial-coordinator-test.mjs": "5a65d2742ab767d13ee8fe68794a82181963916a2e0912a07534a409b7ce29ab",
  "scripts/stage-0-19e4-creator-script-build-persistence-test.mjs": "39a896ff703824b55be7b983f434da759eb61c015453f3b17ca13635a38951f4",
  "scripts/stage-5e1f-agentic-scientific-review-test.mjs": "28c302842e86eaf20a85fdd5917c451a90c5e86b2b0e22b79d5b590f7695a01e",
  "scripts/test-support/creator-script-repair-replay.mjs": "b15c17a8f7167d004f4b9105df5c23f3377704c9e34bdabcacbb5a745e672674",
  "scripts/test-support/creator-script-responses-budget.mjs": "1c3eed6546ae5aa3f9702032a0d80a7651bba2e3a6c0f575026d796e24437049",
  "supabase/migrations/20261213090000_creator_editorial_journal_transactions_v1.sql": "f5d8200cd2e7c5993431b444dbe2e033bd55e7d6ac9baeb71c4ee3723324f50b",
  "vercel.json": "d4a4143c5c888ac18e12f716a761f913a58af12f955666b593d511609645444a"
});
// Exact Step193/194 historical preservation candidate: no new path exemptions.
const CANONICAL_HISTORICAL_PRESERVATION_FILE_HASHES = Object.freeze({
  "app/api/save-project/route.ts": "66e0571b9527b29647ec26874015fc14d939e9030ad7ee4b04a8d3f50a57339e",
  "lib/creator/evidenceGovernance.ts": "7799dac74405a1f65443b630c6b3997e77f9f94e49a950f42150d32da68bd8fc",
  "lib/creator/historicalResearchProtection.ts": "b2084c18bc8c5498fe8149577168ecd0142a050ae37e2c41eddf9ca984c84f9f",
  "lib/creator/usedMediaGovernance.server.ts": "239455b5ad30a724c449805050be0dafb355c9782437bdd72e4acad5172a33db",
  "scripts/creator-historical-research-preservation-test.mjs": "7d051df28e6d8fb00cc36a34a4a6aaadb6fd75ee2ca4505c52cb9aaa1a92fe13",
  "scripts/creator-pr45-historical-compat-test.mjs": "6fc4e2e88ad7325487595fa1eba2bb520e06e7582ff11e1586680ca6487fed9a",
});
// Step 204: exact proof-preserving security gate update; old pins remain.
const STEP204_TYPE_ONLY_GATE_HASHES = Object.freeze({
  "scripts/stage-0-9a-security-consent-baseline-test.mjs": "b56928d7403b3c1b8560676c8c7f22657c20b24b541b64cc090213bfdbf0b489",
});
// Isolated ws 8.23.4 security candidate; retain exact prior release inputs.
const STEP207_WS_SECURITY_FILE_HASHES = Object.freeze({
  "scripts/stage-0-6-smart-asset-reuse-smoke-test.mjs": Object.freeze(["4e669845acb651ef7fbe1e98fda3330704ee3f8135b2ebc0a32cfa87efcedcfa"]),
  "scripts/stage-0-8f-a-health-observability-test.mjs": Object.freeze(["4366e21414c48aa6dd59b6d19f1874fa4758e56e646eca459eba92f307e2c39c"]),
  "scripts/stage-0-8f-b-recovery-operator-test.mjs": Object.freeze(["ca19026dcaef4198c6c536357054326cafb006b54e371c305cfd81aa5b5505ad"]),
  "scripts/stage-0-8g-architecture-closure-test.mjs": Object.freeze(["b5b22679a6196123df409da6e537430337bdd0a72f2851a9bbd0f4ff6ff0c5bb"]),
  "package-lock.json": Object.freeze(["2c5c6e05cf93f4553a03bea0cb3e3423b05c44016cf2dca955e89903e52e88ff"]),
  "export-service/package-lock.json": Object.freeze(["f93238cabb52f2856b40de54d820a28db806e700a6e927769a350ccc54a0f195", "78f8a27d1bce69caf9cfd4dc890f06a1eff9688fcb1088b4f8ea551049c931b2"]),
});
// Exact previously qualified December Count/Paid Parity files, retained separately.
const M2_ECONOMIC_PARITY_FILE_HASHES = Object.freeze({
  "docs/m2-creator-script-budget-v1.proposal.sql": "636476c09b384f3b836b2fb724aab6a550e2fda3816d14a1e900fbdd0f6f1eb1",
  "lib/creator/creatorScriptBuildBudgetRepository.server.ts": "e8e8e96638c22d31106e032580189c1e3bba0ffa0ebc8c62883f78b79a3d0e17",
});
// Exact candidate historical quality restoration hashes; existing admissions preserved.
const HISTORICAL_QUALITY_RECOVERY_FILE_HASHES = Object.freeze({
  "lib/creator/creatorHistoricalQualityCore.ts": "7c36049357abec6062837cb5144e271d2d09a728d8ecbdbda963a623083550d8",
  "lib/creator/creatorHistoricalThemeAdmission.ts": "4f10e811437e1d90b2292ca29150ccc5dcfd1cc7bd99f4ea3771e509f2d75881",
  "lib/creator/creatorScriptBuildEditorialReview.ts": "ee85c5565790b5227cac30e2a1d337e3365d3eeb6cddcfec9f62075546a91812",
  "lib/creator/creatorScriptBuildScriptGenerationCoordinator.ts": "4a7dea01c952cd25cdc1ea0c5ae2faae538143773294a674a4591693e0480364",
  "lib/creator/creatorScriptBuildScriptRepairCoordinator.ts": "7b466ba85e2ef9499c33cfb75e863c9df0d4eeaa08ede26d05460672b2a6b18a",
  "lib/creator/creatorScriptBuildProviders.server.ts": "93e054bcefc7a30c3f73b218287099057c5598ee6ad337be22bbc99e31f449d4",
  "lib/creator/creatorScriptBuildSnapshot.server.ts": "50fbdc99081f6c12205c02527fe2008d3cd047ef023b4a60a296f56cd31b2a01",
  "scripts/historical-quality/F11.mjs": "3c06cb42d03fbf160ce0d731f39582556dc37a35bf301040ff218db55f69ce75",
  "scripts/historical-quality/F13.mjs": "acfc845961c7f9501166ff1334c6d7d06268c905c455077e1cb49a4c51db7000",
  "scripts/historical-quality/F19-pure.mjs": "7f40fefa3e76ac92053af44ec44060f7ab1a840dc501efdc05630322866e1bea",
  "scripts/historical-quality/F7.mjs": "1481c56cc7760dc638f70458cfb1c6660be18eb46c7f4427577376af249fe73e",
  "scripts/historical-quality/snapshot-activation.mjs": "57fcd82e4334705853a4690946ff31bf25059b38fb666ec229f6916cb1d6edf0",
  "scripts/historical-quality/step211-theme-admission-positive.mjs": "73505e737d916f2d24b58ff8fc1e5d5b91c854e4784397612b3b7d9d0921463a",
  "scripts/historical-quality/step211-theme-admission.mjs": "c9e6faa3892115337d66d74499744792ff8a996ea34dada3af5ad846c8c3c24e",
  "scripts/historical-quality/step212-f20-pure.mjs": "57806401499690df810c3d200aee508c16c7cdf90f611a3798b0e6bd40dc678c",
  "scripts/historical-quality/step212-legacy-parity.mjs": "2c9dd48533317c89662706daeebc80357c7b39f40e1b9555637f9e2003fab922",
  "scripts/historical-quality/step212-preview.mjs": "a5e022bd8b90b991d1f0723b6eb6e5feda4b63432e9598ae9c5f66d6a758ce6d",
  "scripts/historical-quality/step212-provider-probe.mjs": "d426770889f18c88fe9f3a69dce772da29e056288596d34fc875253ec13ec7b2",
  "scripts/historical-quality/step212-repair-authority.mjs": "13924346a4e703bb50412e9d0677d6dff4e60b361004a1c9733520f451bde136",
  "scripts/historical-quality/step212-repair-provider-probe.mjs": "4ca49041f255bbd278f21407f70a94b054d9efc3483fb2087d3217bb621d965f",
  "scripts/historical-quality/step213-segment-claims.mjs": "f414a4bab57cd3777255ccc8fd4176cef8cb7ea9bddd6818dd2fd1371b74c909",
  "scripts/historical-quality/step213-segment-provider-probe.mjs": "c1295324bc2c21f88296cccf55eef11c3d7cbb3c81ecb75bb6e16d83edf2465b",
  "scripts/historical-quality/step213-segments.mjs": "dd4687b74e50dc6dacb6cf6c0158008bcee891cfe3fd4a57446a57dc67874f25",
  "scripts/creator-historical-quality-recovery-test.mjs": "60176474ac9412e4345a4803ee47d89e5398f78e241857cb9c794e18417d8222",
  "scripts/stage-0-8a-critical-regression.mjs": "67b35d48b2a3617cc833ec3947a5c3371f25aa0ac257a2cbcc131000419abfa1"
});
// Original 11 gate-only paths, unchanged. All extraction/safety/reconciliation
// additions are exact content pins above, never new prefixes or exemptions.
export const GATE_FILES = Object.freeze([
  ".github/workflows/ci.yml",
  "scripts/stage-0-8a-changed-lint.mjs",
  "scripts/stage-0-8g-architecture-closure-test.mjs",
  "scripts/stage-0-10i-b-visual-system-test.mjs",
  "scripts/stage-0-10i-f-visual-consolidation-test.mjs",
  "scripts/stage-0-11e-azure-readiness-gate-test.mjs",
  "scripts/quality/lint-result.mjs",
  "scripts/quality/p0-workspace-scope.mjs",
  "scripts/quality/p0-scope-admission.json",
  "scripts/p0-quality-gate-test.mjs",
  "docs/P0_QUALITY_GATE_CLOSURE.md",
]);

export function parseWorkspaceStatus(output) {
  const entries = output.split("\0");
  if (entries.pop() !== "") throw Error("WORKSPACE_STATUS_INVALID");
  const paths = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4 || entry[2] !== " ") throw Error("WORKSPACE_STATUS_INVALID");
    paths.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) {
      if (!entries[i + 1]) throw Error("WORKSPACE_STATUS_INVALID");
      paths.push(entries[++i]); // Both sides of a rename/copy must be admitted.
    }
  }
  return [...new Set(paths)];
}

export function readWorkspaceChangePaths() {
  return parseWorkspaceStatus(execFileSync("git", [
    "status", "--porcelain=v1", "--untracked-files=all", "-z",
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }));
}

export function unreviewedWorkspacePaths(paths, allowed, prefixes = [], options = {}) {
  const root = fs.realpathSync(options.root || process.cwd());
  // An explicit fixture root must never inherit another worktree's Git index.
  const gitOptions = { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...(options.root ? {
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  } : {}) };
  const staged = new Set(execFileSync("git", [
    "diff", "--cached", "--name-only", "--no-renames", "-z",
  ], gitOptions).split("\0").filter(Boolean));
  return paths.filter((file) => {
    if (path.isAbsolute(file) || file.split("/").some((part) => !part || part === "." || part === "..")) return true;
    const expected = P0_FILE_HASHES[file];
    const reviewedReplacement = CANONICAL_REPLACEMENT_FILE_HASHES[file] ?? V2_CANONICAL_INSTALLATION_FILE_HASHES[file];
    const reviewedEvidenceRecovery = V2_EVIDENCE_RECOVERY_FILE_HASHES[file];
    const reviewedClaimGrounding = V2_CLAIM_GROUNDING_FILE_HASHES[file];
    const reviewedLegacyDraftRecovery = V2_LEGACY_DRAFT_RECOVERY_FILE_HASHES[file];
    const reviewedRequiredSourcePassages = REQUIRED_SOURCE_PASSAGE_FILE_HASHES[file];
    const reviewedRequiredSourceBuild = REQUIRED_SOURCE_BUILD_FILE_HASHES[file];
    const reviewedM2ClaimOrigin = M2_CLAIM_ORIGIN_FILE_HASHES[file];
    const reviewedM2SourceIdentity = M2_SOURCE_IDENTITY_FILE_HASHES[file];
    const reviewedM2PrefreezeGrounding = M2_PREFREEZE_GROUNDING_FILE_HASHES[file];
    const reviewedM2EditorialCapacity = M2_EDITORIAL_CAPACITY_FILE_HASHES[file];
    const reviewedM2EditorialRequiredSupport = M2_EDITORIAL_REQUIRED_SUPPORT_FILE_HASHES[file];
    const reviewedM2SourceBoundEvidence = M2_SOURCE_BOUND_EVIDENCE_FILE_HASHES[file];
    const reviewedM2ScientificV2Offline = M2_SCIENTIFIC_V2_OFFLINE_FILE_HASHES[file];
    const reviewedM2ScientificSupervisor = M2_SCIENTIFIC_SUPERVISOR_FILE_HASHES[file];
    const reviewedM2DependencyRemediation = M2_DEPENDENCY_REMEDIATION_FILE_HASHES[file];
    const reviewedM2HtmlCaptureV2 = M2_HTML_CAPTURE_V2_FILE_HASHES[file];
    const reviewedExpandedSprint = EXPANDED_SPRINT_FILE_HASHES[file];
    const reviewedFocusedClosure = FOCUSED_CLOSURE_FILE_HASHES[file];
    const reviewedCap12 = CAP12_FILE_HASHES[file];
    const reviewedToolingRemediation = M2_TOOLING_REMEDIATION_FILE_HASHES[file];
    const candidateCap24R3 = M2_CAP24_R3_FILE_HASHES[file];
    const candidateBudgetClosure = M2_BUDGET_CLOSURE_FILE_HASHES[file];
    const candidateEconomicActivation = M2_ECONOMIC_ACTIVATION_FILE_HASHES[file];
    const candidateCanonicalRegression = CANONICAL_REGRESSION_RECONCILIATION_FILE_HASHES[file];
    const candidateR4Reconciliation = CANONICAL_R4_RECONCILIATION_FILE_HASHES[file];
    const candidateHistoricalPreservation = CANONICAL_HISTORICAL_PRESERVATION_FILE_HASHES[file];
    const candidateStep204TypeOnlyGate = STEP204_TYPE_ONLY_GATE_HASHES[file];
    const candidateStep207WsSecurity = STEP207_WS_SECURITY_FILE_HASHES[file];
    const economicParity = M2_ECONOMIC_PARITY_FILE_HASHES[file];
    const historicalQualityRecovery = HISTORICAL_QUALITY_RECOVERY_FILE_HASHES[file];
    if (economicParity || historicalQualityRecovery || expected || reviewedReplacement || reviewedEvidenceRecovery || reviewedClaimGrounding || reviewedLegacyDraftRecovery || reviewedRequiredSourcePassages || reviewedRequiredSourceBuild || reviewedM2ClaimOrigin || reviewedM2SourceIdentity || reviewedM2PrefreezeGrounding || reviewedM2EditorialCapacity || reviewedM2EditorialRequiredSupport || reviewedM2SourceBoundEvidence || reviewedM2ScientificV2Offline || reviewedM2ScientificSupervisor || reviewedM2DependencyRemediation || reviewedM2HtmlCaptureV2 || reviewedExpandedSprint || reviewedFocusedClosure || reviewedCap12 || reviewedToolingRemediation || candidateCap24R3 || candidateBudgetClosure || candidateEconomicActivation || candidateCanonicalRegression || candidateR4Reconciliation || candidateHistoricalPreservation || candidateStep204TypeOnlyGate || candidateStep207WsSecurity) {
      try {
        const target = path.join(root, file);
        if (!fs.lstatSync(target).isFile() || !fs.realpathSync(target).startsWith(root + path.sep)) return true;
        const workingHash = createHash("sha256").update(fs.readFileSync(target)).digest("hex");
        if (workingHash !== economicParity && workingHash !== historicalQualityRecovery && workingHash !== expected && workingHash !== reviewedReplacement &&
            workingHash !== reviewedEvidenceRecovery && workingHash !== reviewedClaimGrounding &&
            workingHash !== reviewedLegacyDraftRecovery &&
            workingHash !== reviewedRequiredSourcePassages &&
            workingHash !== reviewedRequiredSourceBuild &&
            workingHash !== reviewedM2ClaimOrigin &&
            workingHash !== reviewedM2SourceIdentity &&
            workingHash !== reviewedM2PrefreezeGrounding && workingHash !== reviewedM2EditorialCapacity &&
            workingHash !== reviewedM2EditorialRequiredSupport && workingHash !== reviewedM2SourceBoundEvidence &&
            workingHash !== reviewedM2ScientificV2Offline && workingHash !== reviewedM2ScientificSupervisor &&
             workingHash !== reviewedM2DependencyRemediation &&
             workingHash !== reviewedM2HtmlCaptureV2 &&
             workingHash !== reviewedExpandedSprint &&
             workingHash !== reviewedFocusedClosure &&
             workingHash !== reviewedCap12 &&
             workingHash !== reviewedToolingRemediation &&
             workingHash !== candidateCap24R3 &&
             workingHash !== candidateBudgetClosure &&
             workingHash !== candidateEconomicActivation &&
             workingHash !== candidateCanonicalRegression &&
             workingHash !== candidateR4Reconciliation &&
             workingHash !== candidateHistoricalPreservation &&
             workingHash !== candidateStep204TypeOnlyGate &&
             !candidateStep207WsSecurity?.includes(workingHash)) return true;
        // A reviewed working file must not hide a different staged candidate.
        const index = staged.has(file) ? execFileSync("git", ["show", `:${file}`], { ...gitOptions, encoding: undefined }) : null;
        return index !== null && createHash("sha256").update(index).digest("hex") !== workingHash;
      } catch { return true; }
    }
    return !GATE_FILES.includes(file) && !allowed.has(file) && !prefixes.some((prefix) => file.startsWith(prefix));
  });
}

export function verifyCanonicalReplacementMigrationInventory(files, options = {}) {
  const additions = [CANONICAL_REPLACEMENT_MIGRATION, "supabase/migrations/20261213090000_creator_editorial_journal_transactions_v1.sql"];
  const baseline = files.filter((file) => !additions.includes(file));
  if (files.length !== baseline.length + additions.length || additions.some(file => files.filter(f => f === file).length !== 1)
      || baseline.some((file) => file >= CANONICAL_REPLACEMENT_MIGRATION)
      || unreviewedWorkspacePaths(additions, new Set(), [], options).length !== 0) {
    throw Error("CANONICAL_REPLACEMENT_MIGRATION_INVENTORY_INVALID");
  }
  // Callers still verify the original checksum over the entire historical inventory.
  return baseline;
}
