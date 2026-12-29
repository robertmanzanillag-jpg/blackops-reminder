import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import express from 'express';
import { chromium } from 'playwright';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { registerSoftwareFactoryRoutes } from '../server/software-factory-routes.ts';
import { createSignedLocalAuthCookieValue, getAuthenticatedCurrentUserId, LOCAL_AUTH_USER_COOKIE_NAME } from '../server/user-context.ts';

async function closeServerBeforeBrowser(server) {
  if (!server?.listening) return;
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

test('Office > Factory owner can request a report and see its OpenAI response ID', async t => {
  const savedEnv={NODE_ENV:process.env.NODE_ENV,DEFAULT_USER_ID:process.env.DEFAULT_USER_ID,SESSION_SECRET:process.env.SESSION_SECRET,ALLOW_DEV_USER_FALLBACK:process.env.ALLOW_DEV_USER_FALLBACK,PUBLIC_APP_URL:process.env.PUBLIC_APP_URL,AGENT_COUNCIL_STORAGE:process.env.AGENT_COUNCIL_STORAGE};
  Object.assign(process.env,{NODE_ENV:'test',DEFAULT_USER_ID:'factory-owner',SESSION_SECRET:'factory-panel-fixture-secret',ALLOW_DEV_USER_FALLBACK:'true',AGENT_COUNCIL_STORAGE:'postgres'});
  const temp = await mkdtemp(path.join(os.tmpdir(),'factory-panel-'));
  let server, browser;
  t.after(async()=>{
    const cleanupErrors=[];
    try{await closeServerBeforeBrowser(server);}catch(error){cleanupErrors.push(error);}
    try{await browser?.close();}catch(error){cleanupErrors.push(error);}
    try{await rm(temp,{recursive:true,force:true});}catch(error){cleanupErrors.push(error);}
    for(const [key,value] of Object.entries(savedEnv)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    if(cleanupErrors.length)throw new AggregateError(cleanupErrors,'PANEL_TEST_CLEANUP_FAILED');
  });
  await build({nodePaths:process.env.NODE_PATH?.split(path.delimiter),stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{QueryClientProvider}from'@tanstack/react-query';import{queryClient}from'./client/src/lib/queryClient';import{SoftwareFactoryPanel}from'./client/src/components/software-factory-panel';import{useWorkspaceRole}from'./client/src/lib/workspace-role';function OfficeFactoryRoute(){const workspace=useWorkspaceRole();return <main><h1>Oficina</h1>{workspace.isOwner&&<SoftwareFactoryPanel/>}</main>}createRoot(document.getElementById('root')).render(<QueryClientProvider client={queryClient}><OfficeFactoryRoute/></QueryClientProvider>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'iife',platform:'browser',outfile:path.join(temp,'panel.js'),jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
 const app=express();app.use(express.json());
  let paused=true,configured=false,failed=false;const writes=[];const errors=[];let reportRuns=0,reportReads=0;
  const report={orderId:'ord-mxltmmpt-yihs',jobId:'fixture-report',status:'completed',orderClosed:true,report:{text:'Informe CEO completo de prueba.',model:'fixture-model',responseSha256:'a'.repeat(64),receiptSha256:'c'.repeat(64),receipt:{status:'settled',provider:'openai',model:'fixture-model',responseId:'resp_panel_fixture',requestSha256:'b'.repeat(64),settlementEvidenceId:'receipt-evidence',reservedMicroUsd:500000,actualMicroUsd:10000,settledAt:'2026-12-13T12:00:00.000Z',inputTokens:100,outputTokens:20,costCents:1}}};
  app.get('/agents-office',(_req,res)=>res.type('html').send('<html lang="es"><head><title>Oficina · Fábrica</title></head><body><div id="root"></div><script src="/panel.js"></script></body></html>'));
  app.get('/',(_req,res)=>res.redirect('/agents-office'));
 app.get('/panel.js',(_req,res)=>res.sendFile(path.join(temp,'panel.js')));
  app.get('/api/workspace/me',(req,res)=>{const userId=getAuthenticatedCurrentUserId(req);res.json({role:userId==='factory-owner'?'owner':null,revoked:false,canManagePartners:userId==='factory-owner',blackRoomScope:null});});
 app.get('/api/software-factory',(_req,res)=>failed?res.status(503).json({error:'fixture unavailable'}):res.json({checkedAt:new Date().toISOString(),paused,readiness:'blocked',blockers:['No hay señal reciente del ejecutor de la fábrica.'],budget:{month:'2026-11',limitCents:10000,fixedCents:configured?2000:0,spentCents:0,reservedCents:0,remainingCents:configured?8000:10000,configured},metrics:{verifiedDeliveries:0,stagingVerifications:0,regressions:0,humanInterventions:null,rollbacks:0,blockedJobs:0,completedJobs:0,averageCompletedCostCents:null},proposalEvidenceStatus:"complete",reviewedProposals:[{orderId:"historical-order",orderRevision:"c".repeat(64),reviewJobId:"review",projectId:"project",prUrl:"https://github.com/example/repo/pull/1",baseSha:"a".repeat(40),headSha:"b".repeat(40),completedAt:"2026-11-07T01:00:00Z",scope:"reviewed_proposal",orderLink:"historical_unverified",published:false,careerCredit:false}],jobs:[],projects:[]}));
  app.get('/api/software-factory/agents',(_req,res)=>res.json({checkedAt:'2026-12-14T00:00:00.000Z',paused:true,operator:{state:'blocked',code:'LEDGER_NOT_FOUND',checkedAt:'2026-12-14T00:00:00.000Z'},api:{ready:false,text:'No disponible',code:'LEDGER_NOT_FOUND',remainingMicroUsd:null},budget:{month:'2026-12',limitCents:10000,usedCents:0,remainingCents:10000,configured:true},admissions:{today:0,cap:5},openOrders:{readable:true,total:0,reasons:[]},pullRequests:[],agents:[],jobsListComplete:true}));
  app.post('/api/software-factory/:action',(req,res,next)=>{if(req.params.action==='ceo-report')return next();writes.push({action:req.params.action,body:req.body});if(req.params.action==='pause')paused=req.body.paused;if(req.params.action==='budget')configured=true;res.json({ok:true});});
  registerSoftwareFactoryRoutes(app,{ceoReportProcessor:{
    read:async owner=>{assert.equal(owner,'factory-owner');reportReads++;return reportRuns?report:{orderId:'ord-mxltmmpt-yihs',status:'not_started'};},
    run:async owner=>{assert.equal(owner,'factory-owner');reportRuns++;return report;}
  }});
  server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const origin=`http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_APP_URL=origin;
  const memberCookie=createSignedLocalAuthCookieValue('factory-member');const ownerCookie=createSignedLocalAuthCookieValue('factory-owner');
  assert.ok(memberCookie);assert.ok(ownerCookie);
  assert.equal((await fetch(`${origin}/api/software-factory/ceo-report`)).status,401);
  const denied=await fetch(`${origin}/api/software-factory/ceo-report`,{method:'POST',headers:{cookie:`${LOCAL_AUTH_USER_COOKIE_NAME}=${memberCookie}`,origin,'content-type':'application/json'},body:'{}'});
  assert.equal(denied.status,403);assert.equal(reportRuns,0);
   browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||(process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':undefined)});
  const context=await browser.newContext({viewport:{width:390,height:844}});
  await context.addCookies([{name:LOCAL_AUTH_USER_COOKIE_NAME,value:memberCookie,url:origin}]);
  const page=await context.newPage();
  const consoleErrors=[],requestErrors=[],reportApi=[];
 page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if(message.type()==='error')consoleErrors.push(message.text());});
  page.on('requestfailed',request=>requestErrors.push(`${request.url()}:${request.failure()?.errorText||'failed'}`));
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/software-factory/ceo-report')reportApi.push(`${request.method()} ${new URL(request.url()).pathname}`);});
  page.on('response',response=>{if(new URL(response.url()).pathname==='/api/software-factory/ceo-report')reportApi.push(`${response.status()} ${new URL(response.url()).pathname}`);});
 await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await page.goto(origin+'/agents-office');
  await page.getByRole('heading',{name:'Oficina',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Fábrica de software',exact:true}).count(),0,'non-owner cannot open the factory from Office');
  await context.clearCookies();await context.addCookies([{name:LOCAL_AUTH_USER_COOKIE_NAME,value:ownerCookie,url:origin}]);
  await page.reload();await page.getByRole('button',{name:'Fábrica de software',exact:true}).waitFor();
  await page.getByRole('button',{name:'Fábrica de software',exact:true}).click();
 await page.getByRole('heading',{name:'Fábrica pausada'}).waitFor();
  await page.getByTestId('factory-operator-status').waitFor();
  assert.match(await page.getByTestId('factory-operator-status').innerText(),/No se encontró el ledger de crédito compartido/);
  await page.getByRole('heading',{name:'Informe CEO'}).waitFor();
  assert.equal(reportRuns,0);
  await page.getByRole('button',{name:'Solicitar informe CEO'}).click();
   try{await page.getByText('Informe CEO completo de prueba.',{exact:false}).waitFor();}
   catch(error){const body=(await page.locator('body').innerText().catch(()=>'' )).slice(-1200);throw new Error(`CEO_REPORT_PANEL_TIMEOUT:runs=${reportRuns},reads=${reportReads},api=${reportApi.join(',')},body=${body},errors=${[...errors,...consoleErrors,...requestErrors].join('|')}`);}
  assert.match(await page.getByRole('region',{name:'Informe CEO'}).innerText(),/Recibo|Coste liquidado|receipt/i);
  await page.getByText('resp_panel_fixture',{exact:true}).waitFor();
  assert.equal(reportRuns,1);
  assert.ok(reportReads>=1);
 new TextDecoder('utf-8',{fatal:true}).decode(await readFile('client/src/components/software-factory-panel.tsx'));
 assert.ok(!(await page.locator('body').innerText()).includes('\uFFFD'));
 await page.getByText('Vínculo histórico; vigencia de la orden sin verificar.',{exact:true}).waitFor();
 assert.equal(await page.getByRole('link',{name:'Ver propuesta en GitHub'}).getAttribute('href'),'https://github.com/example/repo/pull/1');
 assert.equal(writes.length,0);assert.match(await page.locator('body').innerText(),/0 entregas verificadas/);

 await page.getByLabel('Alojamiento y otros costes fijos').fill('20');
 await page.getByRole('button',{name:'Registrar costes del mes'}).click();
 await page.getByRole('button',{name:'Registrar costes del mes'}).waitFor({state:'detached'});
 assert.deepEqual(writes[0],{action:'budget',body:{fixedCents:2000}});
 await page.getByRole('button',{name:'Reanudar cola'}).click();await page.getByRole('button',{name:'Pausar cola'}).waitFor();
 await page.getByRole('heading',{name:'Necesita preparación'}).waitFor();
 assert.equal(paused,false);
 await page.getByText('Registrar o actualizar una aplicación',{exact:true}).click();
 const values={id:'office',repo:'fixture/office',stagingUrl:'https://staging.example',productionUrl:'https://production.example',healthUrl:'https://production.example/health',testCommand:'npm test',buildCommand:'npm run build',rollbackCommand:'rollback'};
 for(const [key,value] of Object.entries(values))await page.locator(`#factory-project-${key}`).fill(value);
 await page.getByLabel('Recorridos de usuario').fill('login\nlogout');await page.getByRole('button',{name:'Guardar aplicación'}).click();
 await page.getByText('Aplicación registrada; la publicación automática sigue pendiente de verificación.').waitFor();
 assert.deepEqual(writes.at(-1),{action:'projects',body:{...values,journeys:['login','logout']}});
 await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'detached'});
 // Radix restores focus asynchronously after the dialog has unmounted.
 await page.locator('[data-testid="open-software-factory"]:focus').waitFor({state:'visible',timeout:3000});
 assert.equal(await page.getByRole('button',{name:'Fábrica de software',exact:true}).evaluate(element=>element===document.activeElement),true);
 failed=true;await page.getByRole('button',{name:'Fábrica de software',exact:true}).click();await page.getByRole('button',{name:'Reintentar'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Pausar cola'}).count(),0);
 failed=false;await page.getByRole('button',{name:'Reintentar'}).click();await page.getByRole('button',{name:'Pausar cola'}).waitFor();
 await page.getByRole('button',{name:'Pausar cola'}).click();await page.getByRole('button',{name:'Reanudar cola'}).waitFor();
 assert.equal(paused,true);assert.deepEqual(errors,[]);
});
