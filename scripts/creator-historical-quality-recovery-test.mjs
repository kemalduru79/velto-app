import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
const tests = [
  "F7",
  "F11",
  "F13",
  "F19-pure",
  "step211-theme-admission",
  "step211-theme-admission-positive",
  "step212-preview",
  "step212-repair-authority",
  "step212-legacy-parity",
  "step213-segments",
  "step213-segment-claims",
  "step212-f20-pure",
  "step212-provider-probe",
  "step212-repair-provider-probe",
  "step213-segment-provider-probe",
  "snapshot-activation"
];
for (const name of tests) {
  const file = fileURLToPath(new URL("./historical-quality/"+name+".mjs", import.meta.url));
  const result=spawnSync(process.execPath,["--experimental-strip-types",file],{stdio:"inherit"});
  if(result.error)throw result.error;
  if(result.status!==0)process.exit(result.status??1);
}
console.log("HISTORICAL_QUALITY_RECOVERY_PASS ("+tests.length+" tests; synthetic providers only)");
