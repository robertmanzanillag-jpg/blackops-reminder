// Compile the real status function against in-memory modules. No env edits,
// credentials, DB, connector calls, authorization, token refresh or network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transform } from "esbuild";
import { hasRealValue } from "../server/ceo-doctor-cli.ts";

const src = readFileSync(new URL("../server/google-drive-oauth.ts",import.meta.url),"utf8");
const {code}=await transform(src,{format:"cjs",loader:"ts",platform:"node",supported:{"dynamic-import":false}});
const fixture = ({oauth=true,env=false,connector=true,connected=false,database=true,stored=true,error=false}={}) => {
  const calls=[],unexpected=[];
  const values={
    ...(oauth?{GOOGLE_DRIVE_CLIENT_ID:"fixture-id",GOOGLE_DRIVE_CLIENT_SECRET:"fixture-hidden"}:{}),
    ...(env?{GOOGLE_DRIVE_REFRESH_TOKEN:"fixture-hidden"}:{}),
    ...(database?{DATABASE_URL:"fixture-database"}:{}),
  };
  const getGoogleDriveOAuthToken=async user=>{
    calls.push("db:"+user);
    if(error)throw Error("fixture-private-error");
    return stored&&user==="owner" ? {expiresAt:new Date("2026-12-29T00:00:00Z"),scope:"drive",accessToken:"fixture-hidden",refreshToken:"fixture-hidden"} : undefined;
  };
  const requireMock=name=>{
    if(name==="crypto")return {};
    if(name==="./ceo-doctor-cli")return {hasRealValue};
    if(name==="./google-calendar")return {hasReplitGoogleConnectorEnv:()=>connector,hasConnectedReplitGoogleConnector:async()=>{calls.push("connector");return connected;}};
    if(name==="./storage")return {storage:{getGoogleDriveOAuthToken}};
    unexpected.push(name);throw Error("unexpected module");
  };
  const mod={exports:{}};
  const deny=()=>{unexpected.push("network");throw Error("unexpected request");};
  new Function("module","exports","require","process","fetch",code)(mod,mod.exports,requireMock,{env:values},deny);
  return async(user="owner")=>{
    const state=await mod.exports.getGoogleDriveOAuthStatus(user);
    assert.deepEqual(unexpected,[]);
    assert.doesNotMatch(JSON.stringify(state),/fixture-(hidden|private|database)|accessToken|refreshToken/);
    return {state,calls};
  };
};
for(const [name,settings,source,expected,user] of [
  ["stored owner even with connector available",{},"local_oauth",["db:owner"]],
  ["same source as the clip client even with a live connector",{connected:true},"local_oauth",["db:owner"]],
  ["no cross-account fallback",{connected:true},null,["db:other"],"other"],
  ["no false positive from an unused connector",{stored:false,connected:true},null,["db:owner"]],
  ["no database configured",{database:false},null,[]],
  ["database failure redacted",{error:true},null,["db:owner"]],
  ["existing environment priority",{env:true,connected:true},"env_refresh_token",[]],
  ["environment refresh without client cannot use the connector",{env:true,oauth:false,connected:true},null,[]],
  ["environment refresh without client alone",{env:true,oauth:false,connector:false},null,[]],
  ["stored only",{connector:false},"local_oauth",["db:owner"]],
  ["connector only",{oauth:false,connected:true},"replit_connector",["connector"]],
  ["unconnected connector only",{oauth:false},null,["connector"]],
  ["no provider",{oauth:false,connector:false},null,[]],
]){
  test("Drive status — "+name,async()=>{
    const {state,calls}=await fixture(settings)(user);
    assert.equal(state.provider,source);assert.equal(state.connected,Boolean(source));
    assert.equal(state.configured,name!=="no provider");
    assert.deepEqual(calls,expected);
    if(settings.error)assert.ok(state.storageError);
    else assert.equal(state.storageError,null);
    if(source==="local_oauth")assert.equal(state.scope,"drive");
  });
}
