import {readWebEditorialSource,persistEditorialSource,type EditorialSource} from "./office-editorial-source";
import type {BusinessPool} from "./office-business-sources";
// sourceStatus is a fixed enum (never a path, message or content) so /api/health
// tells a missing state.json from an invalid or oversized one.
let status:{enabled:boolean;lastExportAt:string|null;status:"disabled"|"pending"|"ready"|"unavailable";sourceStatus?:EditorialSource["status"]|"export_failed"}={enabled:false,lastExportAt:null,status:"disabled"};
export const officeEditorialSourceStatus=()=>({...status});
export function createEditorialExportCycle(options:{read:()=>Promise<EditorialSource>;persist:(source:EditorialSource)=>Promise<void>;now?:()=>number}){
 let running=false,stopped=false;
 return {stop(){stopped=true;},async tick(){
  if(running||stopped)return false;running=true;
  try{const source=await options.read();if(stopped)return false;await options.persist(source);status={enabled:true,lastExportAt:new Date((options.now??Date.now)()).toISOString(),status:source.status==="available"?"ready":"unavailable",sourceStatus:source.status};return true;}
  catch{status={...status,enabled:true,status:"unavailable",sourceStatus:"export_failed"};return false;}finally{running=false;}
 }};
}
let installed=false;
/** Only the existing canonical source is projected. No agent cycle or publisher. */
export async function startOfficeEditorialExporter(options:{pool:BusinessPool;owner:string;workspaceDir:string}){
 if(installed)return;installed=true;status={enabled:true,lastExportAt:null,status:"pending"};
 const cycle=createEditorialExportCycle({read:()=>readWebEditorialSource({...options,configuredOwner:options.owner}),persist:source=>persistEditorialSource(options.pool,options.owner,options.owner,source)});
 await cycle.tick();const timer=setInterval(()=>{void cycle.tick();},60000);timer.unref();
}
