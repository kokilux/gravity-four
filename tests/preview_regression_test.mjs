/* Regression for the reported failure at the third opening stone.
 * Test real CSP enforcement, not only an allow-scripts sandbox without CSP.
 */
import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const html=readFileSync(ROOT+'/index.html','utf8');
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const strictPolicy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src 'none'";
const wasmPolicy="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; worker-src 'none'";
function withPolicy(policy){return html.replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="'+policy+'">');}
async function open({source=html,setup=null}={}) {
  const page=await browser.newPage({viewport:{width:1100,height:900}});
  const faults=[];page.on('pageerror',e=>faults.push(e.message));
  if(setup)await page.evaluate(setup);
  await page.setContent(source);await page.waitForFunction(()=>window.GravityFour);
  await page.evaluate(()=>GravityFour.newGame('human','max',10));
  return {page,faults};
}
async function opening(page,moves=[4,4,4],level='quick') {
  if(level)await page.evaluate(level=>GravityFour.setDifficulty(level),level);
  for(const col of moves)await page.evaluate(col=>GravityFour.selectColumn(col),col);
  const s=await page.evaluate(()=>GravityFour.getState());
  assert.equal(s.stage,'playing');assert.equal(s.busy,false);assert.equal(s.canPlay,true);
  assert.equal(s.turn,s.humanColor);assert.equal(s.humanColor,s.swapped?2:1);
  assert.ok(s.log.length===3||s.log.length===4);
  assert.deepEqual(s.log.slice(0,3).map(x=>[x.col,x.color]),moves.map((c,i)=>[c,[1,2,1][i]]));
  assert.ok(!(await page.locator('#toast').textContent()).includes('探索を続行できません'));
  return s;
}
async function assertMain(page,kind=null) {
  const info=await page.evaluate(()=>GravityFour.getDiagnostics());
  assert.equal(info.version,'1.4.0');assert.equal(info.transport,'main');
  if(kind)assert.equal(info.kind,kind);
  assert.equal(info.recoveries,1);return info;
}
try {
  // The exact original symptom: workers AND WASM denied by an inline-file viewer.
  {
    const {page,faults}=await open({source:withPolicy(strictPolicy)});
    assert.equal((await page.evaluate(()=>GravityFour.getState())).difficulty,'max');
    await opening(page,[4,4,4],null);await assertMain(page,'js');
    const before=await page.evaluate(()=>GravityFour.getState());
    await page.evaluate(()=>GravityFour.setDifficulty('quick'));
    await page.evaluate(()=>GravityFour.selectColumn(0));
    const after=await page.evaluate(()=>GravityFour.getState());
    assert.equal(after.log.length,before.log.length+2);assert.equal(after.canPlay,true);
    assert.deepEqual(faults,[]);
    await page.screenshot({path:ROOT+'/artifacts/preview-csp-fixed.png',fullPage:true});
    console.log('PASS: default MAX, 3 stones → AI color choice → continued match under strict CSP');
    await page.close();
  }
  // A different opening makes the AI keep second: its next normal MAX move works too.
  {
    const {page,faults}=await open({source:withPolicy(strictPolicy)});
    const s=await opening(page,[0,4,9],null);
    assert.equal(s.swapped,false);assert.equal(s.log.length,4);assert.equal(s.log[3].color,2);
    assert.deepEqual(faults,[]);await page.close();
    console.log('PASS: AI keeps second and plays the fourth stone at default MAX under strict CSP');
  }
  // When only Worker is denied, keep the full C/WASM engine with short UI slices.
  {
    const {page,faults}=await open({source:withPolicy(wasmPolicy)});
    await opening(page);const info=await assertMain(page,'wasm');
    assert.equal(info.main.lastFailure,null);assert.deepEqual(faults,[]);await page.close();
    console.log('PASS: Worker-only restriction retains C/WASM strength');
  }
  // Synchronous SecurityError / missing Worker API / viewer removes inert scripts.
  for(const [name,config] of [
    ['Worker constructor throws',{setup:()=>{window.Worker=class{constructor(){throw new DOMException('Blocked by preview','SecurityError');}};}}],
    ['Worker API absent',{setup:()=>{Object.defineProperty(window,'Worker',{value:undefined,configurable:true});}}],
    ['worker source element missing',{source:html.replace(/<script id="worker-source"[\s\S]*?<\/script>/,'')}]
  ]) {
    const {page,faults}=await open(config);await opening(page);await assertMain(page,'wasm');
    assert.deepEqual(faults,[]);await page.close();console.log('PASS:',name);
  }
  // A blocked/empty worker may fail silently rather than firing onerror.
  {
    const {page,faults}=await open({setup:()=>{
      window.Worker=class{postMessage(){}terminate(){}};
    }});
    await opening(page);const info=await assertMain(page,'wasm');
    assert.match(info.lastError,/ready handshake timed out/);assert.deepEqual(faults,[]);
    await page.close();console.log('PASS: silent startup failure is recovered by ready-handshake timeout');
  }
  // A worker can load but then never return a search result.
  {
    const {page,faults}=await open({setup:()=>{
      window.Worker=class{
        constructor(){setTimeout(()=>this.onmessage?.({data:{type:'ready',engine:'wasm'}}),0);}
        postMessage(){}terminate(){}
      };
    }});
    await opening(page);const info=await assertMain(page,'wasm');
    assert.match(info.lastError,/search response timed out/);assert.deepEqual(faults,[]);
    await page.close();console.log('PASS: silent search failure recovers the same third-stone position');
  }
  // Crash, failed structured clone, and illegal engine response all recover without reset.
  for(const [name,setup] of [
    ['Worker search error',()=>{window.Worker=class{
      constructor(){setTimeout(()=>this.onmessage?.({data:{type:'ready',engine:'wasm'}}),0);}
      postMessage(data){setTimeout(()=>this.onmessage?.({data:{type:'error',id:data.id,message:'Simulated engine crash'}}),0);}
      terminate(){}
    };}],
    ['postMessage throws',()=>{window.Worker=class{
      constructor(){setTimeout(()=>this.onmessage?.({data:{type:'ready',engine:'wasm'}}),0);}
      postMessage(){throw new DOMException('Simulated clone failure','DataCloneError');}terminate(){}
    };}],
    ['illegal Worker result',()=>{window.Worker=class{
      constructor(){setTimeout(()=>this.onmessage?.({data:{type:'ready',engine:'wasm'}}),0);}
      postMessage(data){setTimeout(()=>this.onmessage?.({data:{type:'result',id:data.id,best:99,score:5,engine:'wasm'}}),0);}terminate(){}
    };}]
  ]) {
    const {page,faults}=await open({setup});await opening(page);await assertMain(page,'wasm');
    assert.deepEqual(faults,[]);await page.close();console.log('PASS:',name);
  }
  // Main-thread JS must yield, and undo must abort it without late board mutation.
  {
    const {page,faults}=await open({source:withPolicy(strictPolicy)});
    await opening(page);await page.evaluate(()=>GravityFour.setDifficulty('max'));
    await page.evaluate(()=>{window.__ticks=0;window.__heartbeat=setInterval(()=>window.__ticks++,20);});
    await page.locator('#hint-button').click();
    await page.waitForFunction(()=>GravityFour.getState().busy);
    const before=await page.evaluate(()=>window.__ticks);
    await page.waitForTimeout(220);
    assert.ok((await page.evaluate(()=>window.__ticks))-before>=3,'UI timers continue during cooperative JS search');
    await page.locator('#undo-button').click();
    const reverted=await page.evaluate(()=>GravityFour.getState());
    assert.equal(reverted.stage,'opening');assert.equal(reverted.log.length,2);assert.equal(reverted.busy,false);
    await page.waitForTimeout(1000);
    assert.deepEqual((await page.evaluate(()=>GravityFour.getState())).board,reverted.board);
    assert.deepEqual(faults,[]);await page.close();
    console.log('PASS: UI stays responsive; main-thread undo cancels stale hint results');
  }
  // AI can also create the opening in the same restricted viewer.
  {
    const {page,faults}=await open({source:withPolicy(strictPolicy)});
    await page.evaluate(()=>GravityFour.newGame('ai','quick'));
    await page.waitForFunction(()=>GravityFour.getState().stage==='swap',null,{timeout:12000});
    assert.equal((await page.evaluate(()=>GravityFour.getState())).log.length,3);
    await page.locator('#swap-dialog [data-swap="keep"]').click();
    assert.equal((await page.evaluate(()=>GravityFour.getState())).canPlay,true);
    assert.deepEqual(faults,[]);await page.close();console.log('PASS: AI opening and human color choice under strict CSP');
  }
  console.log('ALL PREVIEW REGRESSION TESTS PASSED');
} finally {await browser.close();}
