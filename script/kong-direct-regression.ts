import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, writeFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { transform } from "esbuild";

const docker = promisify(execFile);
function image() {
  const ref=process.env.KONG_DIRECT_IMAGE || "";
  if (!/^node:22[.0-9-]*-bookworm-slim@sha256:[a-f0-9]{64}$/.test(ref)) throw Error("KONG_DIRECT_GATE_CLOSED");
  return ref;
}
const isolation=["--rm","--pull=never","--network=none","--read-only","--cap-drop=ALL",
  "--security-opt=no-new-privileges","--user=65534:65534","--cpus=1","--memory=256m","--pids-limit=40"];
const limits={timeout:30000,maxBuffer:65536,env:{PATH:"/usr/bin:/bin"}};
export async function checkSandbox() {
  await docker("docker",["pull",image()],{...limits,timeout:90000});
  await docker("docker",["run",...isolation,image(),"node","--version"],limits);
}

type Sample={original:string;filePath:string};
type Patch={content:string;test:string};
async function run(filePath:string, source:string, test:string) {
  const dir=await mkdtemp(join(tmpdir(),"kong-check-"));
  try {
    const target=join(dir,filePath.replace(/\.[^.]+$/,".js"));
    await mkdir(dirname(target),{recursive:true});
    await mkdir(join(dir,"tests"));
    await chmod(dir,0o755);
    const loader=filePath.endsWith("tsx")?"tsx":filePath.endsWith("jsx")?"jsx":"ts";
    const js=(await transform(source,{loader,format:"cjs",target:"node22"})).code;
    const spec=(await transform(test,{loader:"ts",format:"cjs",target:"node22"})).code;
    await writeFile(target,js,{mode:0o644});
    await writeFile(join(dir,"tests/check.js"),spec,{mode:0o644});
    // No credentials, repo checkout, Docker socket, network or writable host path.
    const args=["run",...isolation,"--mount","type=bind,src="+dir+",dst=/case,readonly",
      "--workdir=/case",image(),"timeout","12","node","--test","--test-reporter=tap","tests/check.js"];
    try {
      const {stdout}=await docker("docker",args,limits);
      if(/^# pass [1-9]\d*$/m.test(stdout) && /^# fail 0$/m.test(stdout) &&
        /^# skipped 0$/m.test(stdout) && /^# todo 0$/m.test(stdout)) return "pass";
    } catch(error:any) {
      if (error.code===1 && !error.killed && /ERR_ASSERTION/.test(error.stdout) &&
          /^# fail [1-9]\d*$/m.test(error.stdout)) return "assertion";
    }
    return "unconfirmed";
  } finally {await rm(dir,{recursive:true,force:true})}
}
export async function preflightModule(file:Sample, execute:typeof run=run) {
  if(!/^(client|server|shared)\/[a-zA-Z0-9_./-]+\.(?:tsx?|jsx?|mjs|cjs)$/.test(file.filePath) || file.filePath.includes(".."))
    throw Error("KONG_DIRECT_GATE_CLOSED");
  const path="../"+file.filePath.replace(/\.[^.]+$/,"");
  const test='import "node:test"; import {test} from "node:test"; import '+JSON.stringify(path)+'; test("source loads",()=>{});';
  if(await execute(file.filePath,file.original,test)!=="pass") throw Error("KONG_DIRECT_GATE_CLOSED");
}
export async function regression(file:Sample,patch:Patch,execute:typeof run=run) {
  if(!/^(client|server|shared)\/[a-zA-Z0-9_./-]+\.(?:tsx?|jsx?|mjs|cjs)$/.test(file.filePath) ||
    file.filePath.includes("..") || await execute(file.filePath,file.original,patch.test)!=="assertion" ||
    await execute(file.filePath,patch.content,patch.test)!=="pass") throw Error("KONG_DIRECT_GATE_CLOSED");
}
