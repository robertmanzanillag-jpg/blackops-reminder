import test from "node:test";
import assert from "node:assert/strict";
import {createAsistenteGitHubConnectorTransport,createAsistenteGitHubTransport} from "../server/software-factory-github-transport";
test("dedicated transport cannot send its credential outside Asistente or use unapproved write endpoints",async()=>{
 let calls=0;
 const token="github_pat_"+"a".repeat(60), root="https://api.github.com/repos/robertmanzanillag-jpg/blackops-reminder";
 const request=createAsistenteGitHubTransport(token,(async(url,init)=>{
  calls++; assert.equal(String(url),root); assert.equal(new Headers(init?.headers).get("Authorization"),"Bearer "+token);
  assert.equal(init?.redirect,"error");assert.equal(init?.credentials,"omit");
  assert.equal(new Headers(init?.headers).get("X-GitHub-Api-Version"),"2026-03-10");
  if(calls===2)assert.equal(new Headers(init?.headers).get("Accept"),"application/vnd.github.object+json");
  return Response.json({});
 }) as typeof fetch);
 const signal=new AbortController().signal;
 await request(root,{signal});assert.equal(calls,1);
 for(const url of [root.replace("blackops-reminder","kong-nightlife"),root+"-other",root.replace("api.github.com","example.com"),root+"/issues"]){
  await assert.rejects(request(url,{signal}));
 }
 for(const suffix of ["/merges","/actions/workflows/1/dispatches","/pulls/1/merge","/git/refs/heads/main"]){
  await assert.rejects(request(root+suffix,{method:"POST",signal}));
 }
 await assert.rejects(request(root,{method:"PATCH",signal}));
 await assert.rejects(request(root,{}));assert.equal(calls,1);
 await request(root,{signal,headers:{Accept:"application/vnd.github.object+json"}});assert.equal(calls,2);
 await assert.rejects(request(root,{signal,headers:{Accept:"application/vnd.github.raw+json"}}));assert.equal(calls,2);
});
test("uncertain transport never retries or exposes provider errors",async()=>{
 let calls=0;
 const request=createAsistenteGitHubTransport("github_pat_"+"b".repeat(60),(async()=>{calls++;throw Error("private secret detail");}) as typeof fetch);
 await assert.rejects(request("https://api.github.com/repos/robertmanzanillag-jpg/blackops-reminder",{signal:new AbortController().signal}),/^Error: FACTORY_GITHUB_TRANSPORT_UNCONFIRMED$/);
 assert.equal(calls,1);
});

test("artifact redirect is manual only for exact read-only ZIP endpoint and never followed by bearer transport",async()=>{
 const root="https://api.github.com/repos/robertmanzanillag-jpg/blackops-reminder";let calls=0;
 const request=createAsistenteGitHubTransport("github_pat_"+"c".repeat(60),(async(url,init)=>{calls++;assert.equal(String(url),root+"/actions/artifacts/8/zip");assert.equal(init?.redirect,"manual");return new Response(null,{status:302,headers:{location:"https://storage.blob.core.windows.net/signed"}});}) as typeof fetch);
 assert.equal((await request(root+"/actions/artifacts/8/zip",{signal:new AbortController().signal})).status,302);
 for(const suffix of ["/actions/artifacts/8/zip?other=1","/actions/artifacts/8","/actions/artifacts/0/zip"])await assert.rejects(request(root+suffix,{signal:new AbortController().signal}));
 await assert.rejects(request(root+"/actions/artifacts/8/zip",{method:"POST",signal:new AbortController().signal}));assert.equal(calls,1);
});

test("the cloud token can read the pinned Actions checks and their evidence; the Replit connector cannot",async()=>{
 const root="https://api.github.com/repos/robertmanzanillag-jpg/blackops-reminder",sha="a".repeat(40);let calls=0;
 const token=createAsistenteGitHubTransport("github_pat_"+"d".repeat(60),(async()=>{calls++;return Response.json({});}) as typeof fetch);
 const connector=createAsistenteGitHubConnectorTransport(async()=>{throw Error("NOT_EXPECTED");});
 const signal=new AbortController().signal,reads=["/contents/.github/workflows/factory-candidate-checks.yml?ref="+sha,`/actions/workflows/7/runs?head_sha=${sha}&event=push&per_page=100`,"/actions/runs/9","/actions/runs/9/attempts/1/jobs?per_page=100","/actions/runs/9/artifacts?per_page=100"];
 for(const read of reads){await token(root+read,{signal});await assert.rejects(connector(root+read,{signal}),/READ_DENIED/);await assert.rejects(token(root+read,{method:"POST",signal}),/WRITE_DENIED/);}
 assert.equal(calls,reads.length);
 for(const read of ["/contents/.github/CODEOWNERS?ref="+sha,"/contents/.github/workflows/x.yml?ref=main","/actions/secrets","/actions/runs/9/logs"])await assert.rejects(token(root+read,{signal}),/READ_DENIED/);
});
