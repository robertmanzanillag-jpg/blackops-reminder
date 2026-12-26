// Exercise only the policy reader with simulated metadata. Never open an actual policy file.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {transform} from 'esbuild';

const source=readFileSync(new URL('../server/software-factory-asistente-operator.ts',import.meta.url),'utf8');
const start=source.indexOf('async function privateFile(');
const end=source.indexOf('\n}',start);
assert.ok(start>=0 && end>start, 'privateFile definition must be present');
const fn=source.slice(start,end+2);
assert.match(fn,/^async function privateFile/);

async function simulate({format,symlink=false,canonical,oversized=false,root="/project",regular=true,text="{}"}){
  let reads=0;
  const realpath=async file=>file==='/project'?root:canonical??file;
  const lstat=async()=>({isSymbolicLink:()=>symlink,isFile:()=>regular,size:oversized?99999:2});
  const readFile=async()=>{reads++;return text};
  const args=['path','fileURLToPath','realpath','lstat','readFile'];
  const values=[path.posix,fileURLToPath,realpath,lstat,readFile];
  const fixture='export function bind('+args.join(',')+'){'+fn+';return privateFile}';
  let read;
  if(format==='cjs'){
    const mod={exports:{}};
    const {code}=await transform(fixture,{format,loader:'ts',platform:'node',minify:true,logLevel:'silent'});
    new Function('module','__dirname',code)(mod,'/project/dist');
    read=mod.exports.bind(...values);
  }else{
    const compiled=await transform(fixture,{format:'esm',loader:'ts',platform:'node',define:{'import.meta.url':JSON.stringify('file:///project/server/operator.ts')}});
    const mod=await import('data:text/javascript;base64,'+Buffer.from(compiled.code).toString('base64'));
    read=mod.bind(...values);
  }
  return {read,reads:()=>reads};
}
for(const format of ['cjs','esm']){
  test(format+' reads a bounded external policy once',async()=>{
    const f=await simulate({format});assert.equal(await f.read('/outside/policy.json',65536),'{}');assert.equal(f.reads(),1);
  });
  test(format+' rejects bytes beyond the limit even when file metadata was smaller',async()=>{
    const f=await simulate({format,text:'€'.repeat(22000)});
    await assert.rejects(f.read('/outside/growing.json',65536),{message:'FACTORY_OPERATOR_PRIVATE_FILE_INVALID'});
    assert.equal(f.reads(),1);
  });
  for(const [label,value,options,reason] of [
    ['canonical root','/outside/config.json',{root:'/actual/project',canonical:'/actual/project/config.json'},'PRIVATE_PATH_INVALID'],
    ['non-regular file','/outside/pipe',{regular:false},'PRIVATE_FILE_INVALID'],
    ['relative','local.json',{},'PRIVATE_PATH_REQUIRED'],
    ['repository','/project/config.json',{},'PRIVATE_PATH_INVALID'],
    ['canonical repository target','/outside/link.json',{canonical:'/project/actual.json'},'PRIVATE_PATH_INVALID'],
    ['symlink','/outside/link.json',{symlink:true},'PRIVATE_PATH_INVALID'],
    ['oversized','/outside/large.json',{oversized:true},'PRIVATE_FILE_INVALID']
  ]){
    test(format+' refuses '+label+' before a read',async()=>{
      const f=await simulate({format,...options});
      await assert.rejects(f.read(value,65536),{message:'FACTORY_OPERATOR_'+reason});assert.equal(f.reads(),0);
    });
  }
}
